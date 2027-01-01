#!/usr/bin/env node
// Invariant checks for the GitHub-side controls. Works on the committed ruleset/App JSON in
// .github/rulesets and infra/github-app AND on a live export, so drift is detectable:
//   gh api repos/acts2man/facility-flow-desk/rulesets/<id> > live-main.json
//   node scripts/agent/verify-github-config.mjs live-main.json
// Read-only; exit 0 = every invariant holds, 1 = at least one violated. Pure functions are exported for tests.
import { readFileSync } from "node:fs";

export const GITHUB_ACTIONS_APP_ID = 15368;
export const REQUIRED_CHECKS = ["protected-paths-gate", "ci-test", "ci-build", "ci-lint-ratchet", "ci-sql-proofs-extra", "lint (migration guards)"];
/** Permissions the agent App may ever have. Anything else (incl. administration, workflows, secrets, environments, deployments, statuses, any write on actions/checks) fails. */
export const APP_PERMISSION_CEILING = { metadata: "read", contents: "write", pull_requests: "write", checks: "read", actions: "read" };
const rank = { read: 1, write: 2, admin: 3 };

const rule = (rs, type) => (rs.rules || []).find((r) => r.type === type);

export function checkMainRuleset(rs) {
  const e = [];
  if (rs.enforcement !== "active") e.push("enforcement must be 'active'");
  if (!(rs.conditions?.ref_name?.include || []).includes("refs/heads/main")) e.push("must target refs/heads/main");
  if ((rs.bypass_actors || []).length !== 0) e.push("bypass_actors must be empty (no one, including the agent App and the owner, bypasses main)");
  for (const t of ["deletion", "non_fast_forward"]) if (!rule(rs, t)) e.push(`missing rule: ${t}`);
  const pr = rule(rs, "pull_request")?.parameters;
  if (!pr) e.push("missing rule: pull_request");
  else {
    if (!(pr.required_approving_review_count >= 1)) e.push("pull_request: required_approving_review_count must be >= 1");
    for (const k of ["require_code_owner_review", "require_last_push_approval", "dismiss_stale_reviews_on_push"]) if (pr[k] !== true) e.push(`pull_request: ${k} must be true`);
  }
  const sc = rule(rs, "required_status_checks")?.parameters;
  if (!sc) e.push("missing rule: required_status_checks");
  else {
    for (const name of REQUIRED_CHECKS) {
      const c = (sc.required_status_checks || []).find((x) => x.context === name);
      if (!c) e.push(`required check missing: ${name}`);
      else if (c.integration_id !== GITHUB_ACTIONS_APP_ID) e.push(`required check '${name}' must be pinned to the GitHub Actions app (integration_id ${GITHUB_ACTIONS_APP_ID})`);
    }
  }
  return e;
}

export function checkRestrictNonAgentRuleset(rs) {
  const e = [];
  if (rs.enforcement !== "active") e.push("enforcement must be 'active'");
  const inc = rs.conditions?.ref_name?.include || [];
  const exc = rs.conditions?.ref_name?.exclude || [];
  if (!inc.includes("~ALL")) e.push("must include ~ALL");
  if (!exc.includes("refs/heads/agent/**")) e.push("must exclude refs/heads/agent/** (the only namespace the agent may write)");
  for (const t of ["creation", "update", "deletion"]) if (!rule(rs, t)) e.push(`missing rule: ${t}`);
  for (const b of rs.bypass_actors || []) {
    if (!(b.actor_type === "RepositoryRole" && b.actor_id === 5)) e.push(`bypass actor not allowed: ${b.actor_type}:${b.actor_id} (only repository role Admin)`);
  }
  return e;
}

export function checkAgentNamespaceRuleset(rs) {
  const e = [];
  if (rs.enforcement !== "active") e.push("enforcement must be 'active'");
  if (!(rs.conditions?.ref_name?.include || []).includes("refs/heads/agent/**")) e.push("must target refs/heads/agent/**");
  for (const t of ["non_fast_forward", "deletion"]) if (!rule(rs, t)) e.push(`missing rule: ${t}`);
  if ((rs.bypass_actors || []).length) e.push("bypass_actors must be empty");
  return e;
}

export function checkAppManifest(m) {
  const e = [];
  if (m.public !== false) e.push("the App must be private (public: false)");
  if (m.hook_attributes?.active) e.push("webhooks must be inactive: the agent is not driven by inbound events");
  if ((m.default_events || []).length) e.push("no default events");
  for (const [perm, level] of Object.entries(m.default_permissions || {})) {
    const max = APP_PERMISSION_CEILING[perm];
    if (!max) e.push(`permission not allowed at all: ${perm}`);
    else if (rank[level] > rank[max]) e.push(`permission too high: ${perm}=${level} (ceiling ${max})`);
  }
  for (const must of ["metadata", "contents", "pull_requests"]) if (!m.default_permissions?.[must]) e.push(`missing required permission: ${must}`);
  return e;
}

export function checkAny(obj) {
  if (obj.default_permissions) return ["app manifest", checkAppManifest(obj)];
  if (obj.name === "main-protection") return ["main-protection", checkMainRuleset(obj)];
  if (obj.name === "restrict-non-agent-branches") return ["restrict-non-agent-branches", checkRestrictNonAgentRuleset(obj)];
  if (obj.name === "agent-namespace-guardrails") return ["agent-namespace-guardrails", checkAgentNamespaceRuleset(obj)];
  return ["unknown", [`unrecognised object (name=${obj.name})`]];
}

if (process.argv[1] && process.argv[1].endsWith("verify-github-config.mjs")) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error("usage: verify-github-config.mjs <json file>..."); process.exit(2); }
  let bad = 0;
  for (const f of files) {
    const [kind, errs] = checkAny(JSON.parse(readFileSync(f, "utf8")));
    console.log(`${errs.length ? "FAIL" : "ok  "} ${f} [${kind}]`);
    for (const x of errs) { console.log(`     - ${x}`); bad++; }
  }
  process.exit(bad ? 1 : 0);
}
