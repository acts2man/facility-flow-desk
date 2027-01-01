// Invariants for the three-environment hardening: rulesets, GitHub App, token broker, container specs, Supabase role.
// Structure only. Live behaviour is proven by infra/agent-envs/selftest and supabase/tests/agent_readonly.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { generateKeyPairSync, createVerify } from "node:crypto";
import {
  checkMainRuleset, checkRestrictNonAgentRuleset, checkAgentNamespaceRuleset, checkAppManifest, APP_PERMISSION_CEILING,
} from "../../../../scripts/agent/verify-github-config.mjs";
import { makeJwt, requestBody, REQUESTED_PERMISSIONS } from "../../../../infra/agent-envs/env2-dev/mint-installation-token.mjs";

const ROOT = join(__dirname, "../../../..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const json = (p) => JSON.parse(read(p));
/** File text without comments, so assertions inspect behaviour, not prose. SQL: `--` to end of line. Others: `#` lines only
 * (YAML continuation lines legitimately start with `--flag`). */
const code = (p) => {
  const sql = p.endsWith(".sql");
  return read(p).split("\n").map((l) => (sql ? l.replace(/--.*$/, "") : l)).filter((l) => !(sql ? false : /^\s*#/.test(l))).join("\n");
};

describe("rulesets and App manifest (committed files)", () => {
  it("main-protection satisfies every invariant", () => expect(checkMainRuleset(json(".github/rulesets/main-protection.json"))).toEqual([]));
  it("restrict-non-agent-branches satisfies every invariant", () => expect(checkRestrictNonAgentRuleset(json(".github/rulesets/restrict-non-agent-branches.json"))).toEqual([]));
  it("agent-namespace-guardrails satisfies every invariant", () => expect(checkAgentNamespaceRuleset(json(".github/rulesets/agent-namespace-guardrails.json"))).toEqual([]));
  it("the App manifest is least-privilege", () => expect(checkAppManifest(json("infra/github-app/agent-app-manifest.json"))).toEqual([]));
  it("the verifier rejects each weakening", () => {
    const m = json(".github/rulesets/main-protection.json");
    const weaken = (f) => { const c = structuredClone(m); f(c); return checkMainRuleset(c); };
    expect(weaken((c) => { c.bypass_actors = [{ actor_id: 1, actor_type: "Integration", bypass_mode: "always" }]; }).join()).toMatch(/bypass/);
    expect(weaken((c) => { c.rules.find((r) => r.type === "pull_request").parameters.require_code_owner_review = false; }).join()).toMatch(/code_owner/);
    expect(weaken((c) => { c.rules.find((r) => r.type === "pull_request").parameters.require_last_push_approval = false; }).join()).toMatch(/last_push/);
    expect(weaken((c) => { delete c.rules.find((r) => r.type === "required_status_checks").parameters.required_status_checks[0].integration_id; }).join()).toMatch(/pinned/);
    expect(weaken((c) => { c.enforcement = "evaluate"; }).join()).toMatch(/active/);
    const app = json("infra/github-app/agent-app-manifest.json");
    for (const bad of [["workflows", "write"], ["administration", "write"], ["secrets", "write"], ["environments", "write"], ["statuses", "write"], ["checks", "write"], ["actions", "write"], ["contents", "admin"]]) {
      const c = structuredClone(app); c.default_permissions[bad[0]] = bad[1];
      expect(checkAppManifest(c).length, bad.join("=")).toBeGreaterThan(0);
    }
    expect(Object.keys(APP_PERMISSION_CEILING)).not.toContain("workflows");
  });
  it("every required check name is a real job name in a workflow", () => {
    const wf = ["ci.yml", "protected-paths.yml", "verify-migrations.yml"].map((f) => read(`.github/workflows/${f}`)).join("\n");
    for (const c of json(".github/rulesets/main-protection.json").rules.find((r) => r.type === "required_status_checks").parameters.required_status_checks) {
      expect(wf, c.context).toContain(`name: ${c.context}`);
    }
  });
});

describe("installation-token broker (offline)", () => {
  it("signs a valid RS256 JWT that expires within 10 minutes and requests one repo with narrowed permissions", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" });
    const now = 1_800_000_000;
    const { jwt, claims } = makeJwt({ appId: 12345, privateKeyPem: pem, now });
    const [h, p, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url"))).toEqual({ alg: "RS256", typ: "JWT" });
    expect(claims.exp - now).toBeLessThanOrEqual(600);
    expect(claims.iss).toBe("12345");
    expect(createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey, Buffer.from(s, "base64url"))).toBe(true);
    const body = requestBody();
    expect(body.repositories).toEqual(["facility-flow-desk"]);
    for (const [k, v] of Object.entries(REQUESTED_PERMISSIONS)) {
      const ceil = APP_PERMISSION_CEILING[k];
      expect(ceil, k).toBeTruthy();
      expect(v === ceil || (v === "read" && ceil === "write")).toBe(true);
    }
  });
});

describe("container specs", () => {
  const envs = { env1: "infra/agent-envs/env1-readonly", env2: "infra/agent-envs/env2-dev" };
  for (const [name, dir] of Object.entries(envs)) {
    it(`${name}: internal network only, dropped capabilities, read-only root, non-root, proxy allowlist`, () => {
      const c = code(`${dir}/compose.yaml`);
      expect(c).toMatch(/isolated:\s*\{\s*internal:\s*true\s*\}/);
      expect(c).toMatch(/networks:\s*\[isolated\]/); // the agent service is on the internal network ONLY
      expect(c).toContain("cap_drop: [ALL]");
      expect(c).toContain("no-new-privileges:true");
      expect(c).toMatch(/read_only:\s*true/);
      expect(c).toMatch(/user:\s*"10001:10001"/);
      expect(c).not.toMatch(/privileged:\s*true|network_mode:\s*host|docker\.sock|pid:\s*host/);
      expect(c).not.toMatch(/SUPABASE|SERVICE_ROLE|NETLIFY|STRIPE|RESEND|TELNYX|PINGRAM/i);
      expect(c).toContain("--strict-mcp-config");
      expect(c).not.toContain("--dangerously-skip-permissions");
      const sq = code(`${dir}/squid.conf`);
      expect(sq).toMatch(/http_access deny all\s*$/m);
      expect(sq.split("\n").filter((l) => /^acl (allowed|model_api) dstdomain/.test(l)).join()).not.toMatch(/supabase|netlify|stripe|slack|resend|telnyx|pingram/);
    });
  }
  it("env1 has no shell tool and only the model API is reachable", () => {
    expect(read("infra/agent-envs/env1-readonly/compose.yaml")).toContain('--tools "Read,Grep,Glob"');
    const s = json("infra/agent-envs/env1-readonly/managed-settings.json");
    expect(s.permissions.deny).toEqual(expect.arrayContaining(["Bash", "Write", "Edit", "mcp__*"]));
    expect(s.permissions.allow).toEqual(["Read", "Grep", "Glob"]);
    expect(read("infra/agent-envs/env1-readonly/squid.conf")).not.toMatch(/github\.com/);
    expect(read("infra/agent-envs/env1-readonly/compose.yaml")).toContain(":/workspace:ro");
    for (const a of ["explorer", "reviewer", "migration-analyst"]) {
      const t = read(`infra/agent-envs/env1-readonly/agents/${a}.md`);
      expect(t).toMatch(/^tools: Read, Grep, Glob$/m);
      expect(t).not.toMatch(/PreToolUse|guard\.mjs/);
    }
    const agents = json("infra/agent-envs/env1-readonly/agents/agents.json");
    for (const v of Object.values(agents)) expect(v.tools).toEqual(["Read", "Grep", "Glob"]);
  });
  it("env2 can push only agent/* and has no gh, curl or supabase", () => {
    const s = json("infra/agent-envs/env2-dev/managed-settings.json");
    const allowPush = s.permissions.allow.filter((x) => /git push/.test(x));
    expect(allowPush).toEqual(["Bash(git push origin agent/*)"]);
    expect(s.permissions.deny).toEqual(expect.arrayContaining(["Bash(gh:*)", "Bash(curl:*)", "Bash(supabase:*)", "mcp__*"]));
    expect(read("infra/agent-envs/env2-dev/squid.conf")).toContain("registry.npmjs.org");
  });
  it("launchers delete nothing", () => {
    expect(code("infra/agent-envs/env1-readonly/run-analysis.sh")).not.toMatch(/(^|[\s;&|])rm\s|\btrap\b/);
  });
  it("the self-test never mutates the environment it probes", () => {
    const t = code("infra/agent-envs/selftest/isolation-selftest.sh");
    expect(t).not.toMatch(/\bdate -s\b|\bmount -t\b|(^|[\s;&|])rm\s|echo x >|touch /);
  });
});

describe("Supabase agent_ro proposal", () => {
  it("is outside supabase/migrations, so nothing deploys it", () => {
    expect(() => read("supabase/proposals/agent_readonly/01_agent_readonly_role.sql")).not.toThrow();
  });
  it("role is nologin and non-bypass, views list columns, no sensitive tables are granted", () => {
    const s = code("supabase/proposals/agent_readonly/01_agent_readonly_role.sql");
    expect(s).toMatch(/create role agent_ro nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls/);
    expect(s).not.toMatch(/select \*|grant\s+(insert|update|delete|all)\b[^;]*agent_ro/i);
    expect(s).not.toMatch(/\b(ssn|date_of_birth|dob|password|pin|medi_cal|income|bank)\b/i);
    expect(s).not.toMatch(/statements/); // migration bodies are not exposed
  });
  it("the hardening revokes PUBLIC execute on SECURITY DEFINER functions and never regrants agent_ro", () => {
    const s = code("supabase/proposals/agent_readonly/02_function_exposure_hardening.sql");
    expect(s).toMatch(/revoke execute on function %s from public/);
    expect(s).not.toMatch(/grant[^;]*agent_ro/i);
  });
  it("the proof test always rolls back", () => {
    const t = read("supabase/tests/agent_readonly/01_rollback_test.sql");
    expect(t).toMatch(/^begin;/m);
    expect(t).toMatch(/^rollback;\s*$/m);
    expect(t).toContain("AGENT_RO_PROOF_OK");
  });
});
