import { describe, it, expect } from "vitest";
import { scanText, isEnvFile } from "../../../../infra/agent/lib/secretScan.mjs";
import { scanSnapshot, resolveCommit, SNAPSHOT_EXEMPT } from "../../../../scripts/agent/lib/snapshot.mjs";
import { tempRepo, REPO_ROOT } from "./helpers.js";

const jwt = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.${"s".repeat(20)}`;

describe("secret scan", () => {
  it("finds real secret shapes and returns labels only", () => {
    const labels = scanText(["-----BEGIN " + "RSA PRIVATE KEY-----", "ghp_" + "a".repeat(36), "AKIA" + "A".repeat(16), "sk_live_" + "b".repeat(20), `const password = "${"x".repeat(26)}"`, jwt("service_role")].join("\n"));
    expect(labels).toEqual(expect.arrayContaining(["private-key-block", "github-token", "aws-access-key", "stripe-live-key", "credential-assignment", "jwt-non-anon-role"]));
    expect(JSON.stringify(labels)).not.toMatch(/ghp_|AKIA/);
  });
  it("allows the public anon JWT and ordinary code", () => {
    expect(scanText(`const k = "${jwt("anon")}"`)).toEqual([]);
    expect(scanText("export const total = items.reduce((a, b) => a + b, 0);")).toEqual([]);
  });
  it("recognises environment files", () => {
    for (const p of [".env", ".env.local", "a/.env.production", ".npmrc", "x/.netrc"]) expect(isEnvFile(p)).toBe(true);
    expect(isEnvFile("src/environment.js")).toBe(false);
  });
});

describe("snapshot scan", () => {
  it("refuses env files, symlinks and secrets in a tree", () => {
    const { dir } = tempRepo({ ".env.production": "A=1\n", "src/a.js": `const t = "${"ghp_" + "c".repeat(36)}";\n` });
    const sha = resolveCommit(dir, "HEAD");
    const labels = scanSnapshot(dir, sha).map((f) => f.label);
    expect(labels).toEqual(expect.arrayContaining(["environment-file", "github-token"]));
  });
  it("passes a clean tree", () => { const { dir } = tempRepo(); expect(scanSnapshot(dir, resolveCommit(dir, "HEAD"))).toEqual([]); });
  it("the exemption list is narrow (fake fixtures only)", () => {
    expect(SNAPSHOT_EXEMPT).toHaveLength(1);
    expect(SNAPSHOT_EXEMPT[0].prefix).toBe("supabase/tests/cron_token_from_vault/");
  });
  it("this repository's committed tree has no findings (anon key allowed)", () => {
    expect(scanSnapshot(REPO_ROOT, resolveCommit(REPO_ROOT, "HEAD"))).toEqual([]);
  });
});
