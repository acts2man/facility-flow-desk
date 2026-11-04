// Pure-logic tests for the protected-path rules (docs/agent/protected-paths.json) and the
// guards built on them (scripts/lib/protectedPaths.mjs). These are the tests that keep the
// autonomous-agent safety net honest.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  globToRegExp, matchesGlob, matchPath, evaluateChange, evaluateAuthorization, checkWritePath,
  checkBashCommand, checkReadonlyBash, checkRestrictedWrite, checkReadonlySql, addedLines,
} from "../../../../scripts/lib/protectedPaths.mjs";

const ROOT = join(__dirname, "../../../..");
const rules = JSON.parse(readFileSync(join(ROOT, "docs/agent/protected-paths.json"), "utf8"));
const SHA = "a".repeat(40);

describe("glob matching", () => {
  it("** crosses directories, * does not", () => {
    expect(matchesGlob("supabase/migrations/**", "supabase/migrations/2026_x.sql")).toBe(true);
    expect(matchesGlob("supabase/migrations/**", "supabase/migrations/a/b.sql")).toBe(true);
    expect(matchesGlob("src/lib/payment*.js", "src/lib/paymentsData.js")).toBe(true);
    expect(matchesGlob("src/lib/payment*.js", "src/lib/sub/paymentsData.js")).toBe(false);
    expect(matchesGlob("**/*.sql", "a/b/c.sql")).toBe(true);
    expect(matchesGlob("**/*.sql", "c.sql")).toBe(true);
  });
  it("is anchored and escapes regex characters", () => {
    expect(matchesGlob("package.json", "package.json")).toBe(true);
    expect(matchesGlob("package.json", "xpackage.json")).toBe(false);
    expect(matchesGlob("package.json", "packageXjson")).toBe(false);
    expect(globToRegExp(".env*").test(".env.local")).toBe(true);
  });
  it("normalizes ./ and leading slash", () => {
    expect(matchesGlob("CLAUDE.md", "./CLAUDE.md")).toBe(true);
    expect(matchesGlob("CLAUDE.md", "/CLAUDE.md")).toBe(true);
  });
});

describe("rules file shape", () => {
  it("has unique ids, tiers 2 or 3, non-empty patterns and docs that exist", () => {
    const ids = rules.rules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of rules.rules) {
      expect([2, 3]).toContain(r.tier);
      expect(r.patterns.length).toBeGreaterThan(0);
      expect(r.reason.length).toBeGreaterThan(20);
      for (const d of r.docs || []) expect(() => readFileSync(join(ROOT, d)), d).not.toThrow();
    }
  });
  it("every BILLING_GUARDRAIL.md protected function is covered by a tier-3 path rule and a content rule", () => {
    const guardrail = readFileSync(join(ROOT, "BILLING_GUARDRAIL.md"), "utf8");
    const fns = ["generate_invoices_for_profile", "generate_admission_catchup_for_profile", "compute_admission_catchup", "activate_resident"];
    const cps = rules.rules.flatMap((r) => r.contentPatterns || []).map((c) => new RegExp(c.regex, "i"));
    for (const fn of fns) {
      expect(guardrail).toContain(fn);
      expect(matchPath(rules, `supabase/functions-snapshot/${fn}.sql`).some((h) => h.rule.tier === 3), fn).toBe(true);
      expect(cps.some((re) => re.test(`create or replace function public.${fn}(`)), `content ${fn}`).toBe(true);
    }
    expect(matchPath(rules, "supabase/functions/triggerCatchUpOnProfileCreate/index.ts").some((h) => h.rule.tier === 3)).toBe(true);
    expect(matchPath(rules, "BILLING_GUARDRAIL.md").some((h) => h.rule.tier === 3)).toBe(true);
  });
});

describe("evaluateChange", () => {
  it("passes an ordinary UI change", () => {
    const r = evaluateChange(rules, [{ filename: "src/components/dashboard/Foo.jsx", status: "modified", patch: "+x" }]);
    expect(r.requiredTier).toBe(0);
  });
  it("any migration is tier 2; redefining a billing or payment function is tier 3", () => {
    const base = { filename: "supabase/migrations/20261104000000_x.sql", status: "added" };
    expect(evaluateChange(rules, [{ ...base, patch: "+create table t(id int);" }]).requiredTier).toBe(2);
    const t3 = evaluateChange(rules, [{ ...base, patch: "+create or replace function public.generate_invoices_for_profile(p uuid)" }]);
    expect(t3.requiredTier).toBe(3);
    expect(t3.needsAlsoChanged.map((n) => n.file)).toContain("BILLING_GUARDRAIL.md");
    const pay = evaluateChange(rules, [{ ...base, patch: "+CREATE OR REPLACE FUNCTION record_transport_payout(" }]);
    expect(pay.requiredTier).toBe(3);
  });
  it("only ADDED lines trigger content rules (a removed mention does not)", () => {
    const r = evaluateChange(rules, [{ filename: "supabase/migrations/20261104000001_y.sql", status: "added", patch: "-create or replace function public.activate_resident(\n+select 1;" }]);
    expect(r.requiredTier).toBe(2);
  });
  it("a missing patch on a scannable file fails closed to tier 3", () => {
    const r = evaluateChange(rules, [{ filename: "supabase/migrations/20261104000002_z.sql", status: "added" }]);
    expect(r.requiredTier).toBe(3);
  });
  it("a rename out of a protected path still counts", () => {
    const r = evaluateChange(rules, [{ filename: "docs/old/BILLING.md", previous_filename: "BILLING_GUARDRAIL.md", status: "renamed", patch: "" }]);
    expect(r.requiredTier).toBe(3);
  });
  it("tier-3 billing change is satisfied only when BILLING_GUARDRAIL.md also changes", () => {
    const engine = { filename: "supabase/functions-snapshot/run_recurring_billing.sql", status: "modified", patch: "+x" };
    expect(evaluateChange(rules, [engine]).needsAlsoChanged.map((n) => n.file)).toEqual(["BILLING_GUARDRAIL.md"]);
    const withMigration = { filename: "supabase/migrations/20261104000003_w.sql", status: "added", patch: "+create or replace function public.run_recurring_billing()" };
    expect(evaluateChange(rules, [withMigration]).needsAlsoChanged.map((n) => n.file)).toEqual(["BILLING_GUARDRAIL.md"]);
    const both = [withMigration, { filename: "BILLING_GUARDRAIL.md", status: "modified", patch: "+| log |" }];
    expect(evaluateChange(rules, both).needsAlsoChanged).toEqual([]);
  });
  it("governance files are protected (so a PR cannot quietly weaken CI, hooks or agents)", () => {
    for (const f of [".github/workflows/ci.yml", ".github/CODEOWNERS", ".claude/settings.json", ".claude/hooks/guard.mjs", ".claude/agents/reviewer.md", "scripts/lib/protectedPaths.mjs", "scripts/eslint-baseline.json", "eslint.config.js", "package.json", "CLAUDE.md", "supabase/config.toml"]) {
      expect(matchPath(rules, f).length, f).toBeGreaterThan(0);
    }
  });
  it("addedLines ignores the +++ header", () => {
    expect(addedLines("+++ b/x\n+a\n-b\n c")).toEqual(["a"]);
  });
});

describe("evaluateAuthorization (bound to the head sha)", () => {
  const owner = { user: { login: "acts2man" }, author_association: "OWNER" };
  it("no protected paths: ok", () => {
    expect(evaluateAuthorization({ rules, requiredTier: 0, headSha: SHA }).ok).toBe(true);
  });
  it("tier 2 via comment for the current sha", () => {
    const c = [{ ...owner, body: `/authorize-protected tier2 ${SHA}` }];
    expect(evaluateAuthorization({ rules, requiredTier: 2, headSha: SHA, comments: c }).ok).toBe(true);
  });
  it("a comment for an OLD sha is rejected after a new push", () => {
    const c = [{ ...owner, body: `/authorize-protected tier2 ${"b".repeat(40)}` }];
    expect(evaluateAuthorization({ rules, requiredTier: 2, headSha: SHA, comments: c }).ok).toBe(false);
  });
  it("a non-authorizer or non-owner association is rejected", () => {
    expect(evaluateAuthorization({ rules, requiredTier: 2, headSha: SHA, comments: [{ user: { login: "someone" }, author_association: "OWNER", body: `/authorize-protected tier2 ${SHA}` }] }).ok).toBe(false);
    expect(evaluateAuthorization({ rules, requiredTier: 2, headSha: SHA, comments: [{ user: { login: "acts2man" }, author_association: "NONE", body: `/authorize-protected tier2 ${SHA}` }] }).ok).toBe(false);
  });
  it("a tier 2 comment does not satisfy tier 3", () => {
    const c = [{ ...owner, body: `/authorize-protected tier2 ${SHA}` }];
    expect(evaluateAuthorization({ rules, requiredTier: 3, headSha: SHA, comments: c }).ok).toBe(false);
  });
  it("tier 3 needs the BILLING_GUARDRAIL exact form in the same comment", () => {
    const bare = [{ ...owner, body: `/authorize-protected tier3 ${SHA}` }];
    expect(evaluateAuthorization({ rules, requiredTier: 3, headSha: SHA, comments: bare }).ok).toBe(false);
    const full = [{ ...owner, body: `/authorize-protected tier3 ${SHA}\nYes, I authorize modification to generate_invoices_for_profile for the gap fix.` }];
    expect(evaluateAuthorization({ rules, requiredTier: 3, headSha: SHA, comments: full }).ok).toBe(true);
  });
  it("an approving review counts for tier 2 only, only on the current sha", () => {
    const rv = (sha) => [{ user: { login: "acts2man" }, state: "APPROVED", commit_id: sha }];
    expect(evaluateAuthorization({ rules, requiredTier: 2, headSha: SHA, reviews: rv(SHA) }).ok).toBe(true);
    expect(evaluateAuthorization({ rules, requiredTier: 2, headSha: SHA, reviews: rv("c".repeat(40)) }).ok).toBe(false);
    expect(evaluateAuthorization({ rules, requiredTier: 3, headSha: SHA, reviews: rv(SHA) }).ok).toBe(false);
  });
  it("a malformed head sha fails closed", () => {
    expect(evaluateAuthorization({ rules, requiredTier: 2, headSha: "abc" }).ok).toBe(false);
  });
});

describe("local guards", () => {
  it("blocks writes to protected paths unless the owner launched with the matching auth", () => {
    expect(checkWritePath(rules, "supabase/migrations/20261104000000_x.sql", "").decision).toBe("deny");
    expect(checkWritePath(rules, "supabase/migrations/20261104000000_x.sql", "tier2").decision).toBe("allow");
    expect(checkWritePath(rules, "BILLING_GUARDRAIL.md", "tier2").decision).toBe("deny");
    expect(checkWritePath(rules, "BILLING_GUARDRAIL.md", "tier3").decision).toBe("allow");
    expect(checkWritePath(rules, "src/components/dashboard/Foo.jsx", "").decision).toBe("allow");
    expect(checkWritePath(rules, "BILLING_GUARDRAIL.md", "").reason).toMatch(/exact-form authorization/i);
  });
  it("bash: blocks the main push, merges, deploys, supabase CLI and live-service calls; asks on force-push", () => {
    const push = ["git", "push"].join(" ");
    const blocked = [`${push} origin main`, `${push} -u origin HEAD:main`, "gh pr merge 12 --squash", "supabase db push", "supabase functions deploy x", "netlify deploy --prod", "curl -s https://abc.supabase.co/rest/v1/x", `${push} origin --delete feature/x`];
    for (const c of blocked) expect(checkBashCommand(rules, c, "").decision, c).toBe("deny");
    expect(checkBashCommand(rules, `${push} --force-with-lease origin feature/x`, "").decision).toBe("ask");
    expect(checkBashCommand(rules, `${push} -u origin feature/csv-export`, "").decision).toBe("allow");
    expect(checkBashCommand(rules, "npx vitest run", "").decision).toBe("allow");
  });
  it("bash: blocks shell writes to protected paths, allows reads and scratch writes", () => {
    expect(checkBashCommand(rules, "echo x > .github/CODEOWNERS", "").decision).toBe("deny");
    expect(checkBashCommand(rules, "sed -i s/a/b/ BILLING_GUARDRAIL.md", "").decision).toBe("deny");
    expect(checkBashCommand(rules, "cp /tmp/x supabase/migrations/20261104000000_a.sql", "").decision).toBe("deny");
    expect(checkBashCommand(rules, "cat BILLING_GUARDRAIL.md", "").decision).toBe("allow");
    expect(checkBashCommand(rules, "echo hi > /tmp/scratch.txt", "").decision).toBe("allow");
  });
  it("read-only bash: allows reads, rejects writes, redirection, substitution and mutating git", () => {
    for (const c of ["git diff origin/main...HEAD", "git log --oneline -5 | head", "grep -rn foo src | wc -l", "ls -la docs", "sed -n 1,20p README.md", "find src -name '*.js'", "git branch -a", "node scripts/lint-migrations.mjs 2>&1"]) {
      expect(checkReadonlyBash(c).decision, c).toBe("allow");
    }
    const denied = ["rm -rf dist", "echo a > x", "git commit -m x", "git push", "git checkout main", "sed -i s/a/b/ f", "find . -delete", "cat $(whoami)", "npm install", "cat a | tee b", "git branch -D x", "git config user.email x@y", "curl https://example.com", "awk 'BEGIN{system(\"id\")}'"];
    for (const c of denied) expect(checkReadonlyBash(c).decision, c).toBe("deny");
    expect(checkReadonlyBash("bash scripts/verify-loan-sql.sh", ["^bash scripts/verify-[a-z0-9-]+-sql\\.sh$"]).decision).toBe("allow");
    expect(checkReadonlyBash("bash scripts/verify-loan-sql.sh").decision).toBe("deny");
  });
  it("restricted writers stay inside their lane and still respect protection", () => {
    const tests = ["**/__tests__/**", "supabase/tests/**"];
    expect(checkRestrictedWrite(rules, "src/lib/__tests__/foo.test.js", tests, "").decision).toBe("allow");
    expect(checkRestrictedWrite(rules, "src/lib/foo.js", tests, "").decision).toBe("deny");
    expect(checkRestrictedWrite(rules, "CLAUDE.md", ["**/*.md"], "").decision).toBe("deny");
    expect(checkRestrictedWrite(rules, "docs/agent/DOMAIN_INDEX.md", ["docs/**", "**/*.md"], "").decision).toBe("allow");
  });
  it("live SQL: read-only only", () => {
    const ok = ["select count(*) from resident", "with x as (select 1) select * from x;", "select created_at, updated_at from t where note = 'please update and delete'", "explain select 1", "-- hi\nselect 1"];
    for (const q of ok) expect(checkReadonlySql(rules, q).decision, q).toBe("allow");
    const bad = ["insert into t values (1)", "update t set a=1", "delete from t", "drop table t", "create table t(a int)", "alter table t add c int", "select 1; select 2", "select * from t for update", "with x as (delete from t returning *) select * from x", "select pg_sleep(10)", "select set_config('a','b',false)", "explain analyze select 1", "begin", "grant all on t to anon", "", "select nextval('s')", "do $$ begin end $$"];
    for (const q of bad) expect(checkReadonlySql(rules, q).decision, q).toBe("deny");
  });
});
