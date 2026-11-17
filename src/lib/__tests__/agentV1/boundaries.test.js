import { describe, it, expect } from "vitest";
import { frame, unframe, MARK } from "../../../../infra/agent/lib/frame.mjs";
import { containsSecretValue } from "../../../../scripts/agent/lib/secretValue.mjs";
import { unexpectedMounts, gatewayCandidates, seccompFiltered, suspiciousEnvNames, runSelftest } from "../../../../infra/agent/selftest.mjs";
import { PLACEHOLDER_KEY } from "../../../../infra/agent/proxy/model-gateway.mjs";

const KEY = "sk-ant-api03-" + "Zq9".repeat(14);
const ALLOWED = ["changes.patch", "result.json", "repair-ledger.json"];

describe("output frame (replaces the writable /out bind mount)", () => {
  it("round-trips allowed files", () => {
    const f = unframe(frame({ "result.json": '{"a":1}', "changes.patch": "diff" }) + "\n", { allowed: ALLOWED, required: ["result.json"] });
    expect(f.ok).toBe(true); expect(f.files["result.json"].toString()).toBe('{"a":1}');
  });
  it.each([["a path-traversal name", { "../../etc/cron.d/x": "x" }], ["an absolute name", { "/etc/passwd": "x" }], ["an unlisted name", { "evil.sh": "x" }], ["a hidden name", { ".bashrc": "x" }], ["a name with a slash", { "a/b.json": "x" }]])("rejects %s", (_n, files) => {
    const f = unframe(frame({ "result.json": "{}", ...files }), { allowed: ALLOWED });
    expect(f.ok).toBe(false); expect(Object.keys(f.files)).toEqual(["result.json"]);
  });
  it("caps sizes, requires named files, and survives garbage and log noise", () => {
    expect(unframe(frame({ "changes.patch": Buffer.alloc(6 * 1024 * 1024) }), { allowed: ALLOWED }).ok).toBe(false);
    expect(unframe(frame({ "result.json": "{}" }), { allowed: ALLOWED, required: ["changes.patch"] }).ok).toBe(false);
    for (const bad of ["", "no frame here", MARK + "!!!notbase64", MARK + Buffer.from("[1,2]").toString("base64"), MARK + Buffer.from('{"v":2,"files":{}}').toString("base64")]) expect(unframe(bad, { allowed: ALLOWED }).ok).toBe(false);
    expect(unframe("progress...\nmore logs\n" + frame({ "result.json": "{}" }) + "\n", { allowed: ALLOWED }).ok).toBe(true);
  });
  it("uses the LAST frame, so an earlier forged line printed by test code is not what is read", () => {
    const forged = frame({ "result.json": '{"status":"passed"}' }), real = frame({ "result.json": '{"status":"failed"}' });
    expect(unframe(forged + "\n" + real, { allowed: ALLOWED }).files["result.json"].toString()).toContain("failed");
  });
});

describe("H9: model-key leak detection", () => {
  const variants = {
    plain: `x ${KEY} y`, reversed: [...KEY].reverse().join(""), hex: Buffer.from(KEY).toString("hex"), base64: Buffer.from(KEY).toString("base64"),
    "base64 shifted 1": Buffer.from("A" + KEY).toString("base64"), "base64 shifted 2": Buffer.from("AB" + KEY).toString("base64"), base64url: Buffer.from(KEY).toString("base64url"),
    "split with separators": KEY.match(/.{1,6}/g).join("-"), "split with comments": KEY.match(/.{1,20}/g).join("/*x*/"), "uppercased": KEY.toUpperCase(),
  };
  it.each(Object.entries(variants))("finds the key hidden as: %s", (_n, text) => { expect(containsSecretValue(text, KEY)).toBe(true); });
  it("does not fire on ordinary text, short secrets or the placeholder", () => {
    expect(containsSecretValue("export const total = items.length;", KEY)).toBe(false);
    expect(containsSecretValue("anything", "short")).toBe(false);
    expect(containsSecretValue("anything", "")).toBe(false);
    expect(PLACEHOLDER_KEY.startsWith("sk-")).toBe(false);
  });
});

describe("H6: isolation checks (pure helpers; the checks run for real inside the container)", () => {
  const MI_OK = ["1 0 0:1 / / ro - overlay overlay rw", "2 1 0:2 / /proc rw - proc proc rw", "3 1 0:3 / /dev rw - tmpfs tmpfs rw", "4 3 0:4 / /dev/pts rw - devpts devpts rw", "5 1 0:5 / /sys ro - sysfs sysfs ro", "6 1 0:6 / /work rw - tmpfs tmpfs rw", "7 1 0:7 / /home/agent rw - tmpfs tmpfs rw", "8 1 0:8 / /tmp rw - tmpfs tmpfs rw", "9 1 0:9 / /out rw - tmpfs tmpfs rw", "10 1 8:1 /x/task.json /task/task.json ro,relatime - ext4 /dev/sda1 rw", "11 1 8:1 /etc/hosts /etc/hosts rw - ext4 /dev/sda1 rw", "12 1 8:1 /e/resolv.conf /etc/resolv.conf rw - ext4 /dev/sda1 rw"].join("\n");
  it("accepts the exact mounts a hardened container has", () => { expect(unexpectedMounts(MI_OK)).toEqual([]); });
  it.each([["docker socket", "20 1 0:20 /docker.sock /var/run/docker.sock rw - tmpfs tmpfs rw"], ["host home", "20 1 8:1 /home/user /host rw - ext4 /dev/sda1 rw"], ["root filesystem", "20 1 8:1 / /mnt rw - ext4 /dev/sda1 rw"], ["ssh keys", "20 1 8:1 /k /root/.ssh rw - ext4 /dev/sda1 rw"], ["writable task file", "20 1 8:1 /t /task/task.json rw,relatime - ext4 /dev/sda1 rw"]])("flags a %s mount", (_n, line) => {
    expect(unexpectedMounts(MI_OK + "\n" + line).length).toBeGreaterThan(0);
  });
  it("derives the Docker bridge/host addresses to probe from the route table", () => {
    const route = "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\nzeth0\t00000000\t0101A8C0\t0003\t0\t0\t0\t00000000\neth0\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\n".replace(/z/g, "");
    expect(gatewayCandidates(route).sort()).toEqual(["192.168.1.1"]);
    expect(gatewayCandidates("Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\n")).toEqual([]);
  });
  it("detects seccomp and credential-looking environment names", () => {
    expect(seccompFiltered("Seccomp:\t2\n")).toBe(true); expect(seccompFiltered("Seccomp:\t0\n")).toBe(false);
    expect(suspiciousEnvNames({ DOCKER_HOST: "x", GH_TOKEN: "x", ANTHROPIC_API_KEY: "x", PATH: "/bin" }).sort()).toEqual(["DOCKER_HOST", "GH_TOKEN"]);
  });
  it("fails on this host (not a hardened container) and says which checks failed without printing values", async () => {
    const r = await runSelftest({ env: { ...process.env, ANTHROPIC_API_KEY: KEY, GITHUB_TOKEN: "x" }, gatewayUrl: undefined, offline: true });
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.name.startsWith("model key is absent")).ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(KEY);
  }, 30000);
  it("a real key in the sandbox environment fails the self-test even when everything else passes", async () => {
    const r = await runSelftest({ env: { PATH: process.env.PATH, ANTHROPIC_API_KEY: KEY }, offline: true });
    expect(r.checks.find((c) => c.name.startsWith("model key is absent")).ok).toBe(false);
  }, 30000);
});
