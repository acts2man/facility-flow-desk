import { describe, it, expect } from "vitest";
import { suspiciousEnvNames, capEffIsZero, noNewPrivsSet, runSelftest, FORBIDDEN_PATHS } from "../../../../infra/agent/selftest.mjs";

describe("security-boundary self-test (pure helpers; the container run itself is UNVERIFIED without Docker)", () => {
  it("flags credential-looking env names but allows the model key", () => {
    expect(suspiciousEnvNames({ ANTHROPIC_API_KEY: "x", PATH: "/bin", HOME: "/h", GITHUB_TOKEN: "x", SUPABASE_SERVICE_ROLE_KEY: "x", CRON_TOKEN: "x", AWS_SECRET_ACCESS_KEY: "x", NETLIFY_AUTH_TOKEN: "x", DB_PASSWORD: "x" }).sort())
      .toEqual(["AWS_SECRET_ACCESS_KEY", "CRON_TOKEN", "DB_PASSWORD", "GITHUB_TOKEN", "NETLIFY_AUTH_TOKEN", "SUPABASE_SERVICE_ROLE_KEY"]);
    expect(suspiciousEnvNames({ ANTHROPIC_API_KEY: "x", PATH: "/bin", HTTPS_PROXY: "http://p" })).toEqual([]);
  });
  it("reads capability and no-new-privs fields", () => {
    expect(capEffIsZero("Name: node\nCapEff:\t0000000000000000\n")).toBe(true);
    expect(capEffIsZero("CapEff:\t00000000a80425fb\n")).toBe(false);
    expect(capEffIsZero("")).toBe(false);
    expect(noNewPrivsSet("NoNewPrivs:\t1\n")).toBe(true); expect(noNewPrivsSet("NoNewPrivs:\t0\n")).toBe(false);
  });
  it("covers the docker socket and credential files", () => { expect(FORBIDDEN_PATHS).toEqual(expect.arrayContaining(["/var/run/docker.sock", "/home/agent/.ssh", "/home/agent/.config/gh"])); });
  it("fails on a host that is not the hardened container (this sandbox has direct internet and no read-only root)", async () => {
    const r = await runSelftest({ env: { ...process.env, GITHUB_TOKEN: "x" }, expectProxy: false });
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.name === "no credential-looking environment variables").ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("GITHUB_TOKEN");
  }, 20000);
});
