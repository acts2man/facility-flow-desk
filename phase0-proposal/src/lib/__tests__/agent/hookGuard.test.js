// End-to-end: runs the real hook entrypoint (.claude/hooks/guard.mjs) with Claude Code's stdin
// contract and asserts the exit codes / output the harness acts on.
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const ROOT = join(__dirname, "../../../..");
const GUARD = join(ROOT, ".claude/hooks/guard.mjs");

function run(mode, input, { env = {}, args = [] } = {}) {
  const r = spawnSync("node", [GUARD, mode, ...args], {
    input: JSON.stringify({ cwd: ROOT, ...input }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT, CLAUDE_PROTECTED_AUTH: "", ...env },
  });
  return { code: r.status, stderr: r.stderr, stdout: r.stdout };
}
const edit = (file_path) => ({ tool_name: "Edit", tool_input: { file_path, old_string: "a", new_string: "b" } });
const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });

describe("guard.mjs protect", () => {
  it("blocks (exit 2) an Edit of a tier-3 file and explains the exact-form requirement", () => {
    const r = run("protect", edit(join(ROOT, "BILLING_GUARDRAIL.md")));
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/PROTECTED PATH \(tier 3/);
    expect(r.stderr).toMatch(/exact-form/i);
  });
  it("blocks migrations and governance files; allows ordinary source", () => {
    expect(run("protect", edit(join(ROOT, "supabase/migrations/20261104000000_x.sql"))).code).toBe(2);
    expect(run("protect", edit(join(ROOT, ".github/workflows/ci.yml"))).code).toBe(2);
    expect(run("protect", edit(join(ROOT, "src/components/dashboard/AppManagerDashboard.jsx"))).code).toBe(0);
  });
  it("the owner's launch-time auth (not the agent) unlocks tier 2 but not tier 3", () => {
    expect(run("protect", edit(join(ROOT, "package.json")), { env: { CLAUDE_PROTECTED_AUTH: "tier2" } }).code).toBe(0);
    expect(run("protect", edit(join(ROOT, "BILLING_GUARDRAIL.md")), { env: { CLAUDE_PROTECTED_AUTH: "tier2" } }).code).toBe(2);
    expect(run("protect", edit(join(ROOT, "BILLING_GUARDRAIL.md")), { env: { CLAUDE_PROTECTED_AUTH: "tier3" } }).code).toBe(0);
  });
  it("blocks pushing to main and merging; asks on force-push; allows a feature-branch push", () => {
    const push = ["git", "push"].join(" ");
    expect(run("protect", bash(`${push} origin main`)).code).toBe(2);
    expect(run("protect", bash("gh pr merge 5 --squash")).code).toBe(2);
    const ask = run("protect", bash(`${push} --force-with-lease origin feature/x`));
    expect(ask.code).toBe(0);
    expect(JSON.parse(ask.stdout).hookSpecificOutput.permissionDecision).toBe("ask");
    expect(run("protect", bash(`${push} -u origin feature/x`)).code).toBe(0);
  });
  it("only read-only SQL reaches the live database", () => {
    const sql = (query) => ({ tool_name: "mcp__Supabase__execute_sql", tool_input: { query } });
    expect(run("protect", sql("select count(*) from resident")).code).toBe(0);
    expect(run("protect", sql("update resident set status = 'x'")).code).toBe(2);
    expect(run("protect", sql("drop table resident")).code).toBe(2);
  });
  it("pull requests must be drafts", () => {
    const pr = (draft) => ({ tool_name: "mcp__github__create_pull_request", tool_input: { title: "t", head: "h", base: "main", draft } });
    expect(run("protect", pr(false)).code).toBe(2);
    expect(run("protect", pr(undefined)).code).toBe(2);
    expect(run("protect", pr(true)).code).toBe(0);
    const upd = (tool_input) => ({ tool_name: "mcp__github__update_pull_request", tool_input });
    expect(run("protect", upd({ draft: false })).code).toBe(2);
    expect(run("protect", upd({ title: "new" })).code).toBe(0);
  });
  it("fails closed on malformed input", () => {
    const r = spawnSync("node", [GUARD, "protect"], { input: "not json", encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT } });
    expect(r.status).toBe(2);
    expect(run("bogus-mode", bash("ls")).code).toBe(2);
  });
});

describe("guard.mjs readonly-bash / write-only", () => {
  it("read-only shell", () => {
    expect(run("readonly-bash", bash("git diff origin/main...HEAD | head -50")).code).toBe(0);
    expect(run("readonly-bash", bash("git commit -m x")).code).toBe(2);
    expect(run("readonly-bash", bash("echo hi > out.txt")).code).toBe(2);
    expect(run("readonly-bash", bash("node scripts/lint-migrations.mjs 2>&1")).code).toBe(0);
  });
  it("migration analyst may run SQL proof scripts, nothing else mutating", () => {
    const re = "^(PGPORT=[0-9]+ )?bash scripts/verify-[a-z0-9-]+-sql\\.sh$";
    expect(run("readonly-bash", bash("PGPORT=55555 bash scripts/verify-loan-sql.sh"), { args: [re] }).code).toBe(0);
    expect(run("readonly-bash", bash("bash scripts/other.sh"), { args: [re] }).code).toBe(2);
  });
  it("write-only lanes", () => {
    const tests = "**/__tests__/**,supabase/tests/**";
    expect(run("write-only", edit(join(ROOT, "src/lib/__tests__/x.test.js")), { args: [tests] }).code).toBe(0);
    expect(run("write-only", edit(join(ROOT, "src/lib/x.js")), { args: [tests] }).code).toBe(2);
    expect(run("write-only", edit(join(ROOT, "CLAUDE.md")), { args: ["docs/**,**/*.md"] }).code).toBe(2);
    expect(run("write-only", edit(join(ROOT, "docs/agent/DOMAIN_INDEX.md")), { args: ["docs/**,**/*.md"] }).code).toBe(0);
  });
});
