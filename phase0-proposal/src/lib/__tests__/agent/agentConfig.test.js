// Pins the autonomous-engineering configuration: permissions, hooks, agent tool lists and
// write lanes, CODEOWNERS coverage of the machine-readable rules, and the CI workflows.
// If someone weakens a guard, one of these fails.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "../../../..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const settings = JSON.parse(read(".claude/settings.json"));
const rules = JSON.parse(read("docs/agent/protected-paths.json"));
const deny = new Set(settings.permissions.deny);
const allow = new Set(settings.permissions.allow);

function frontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) throw new Error("no frontmatter");
  const fm = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([a-zA-Z]+):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].trim();
  }
  return { fm, raw: m[1], body: text.slice(m[0].length) };
}

describe(".claude/settings.json", () => {
  it("denies merging, approving, deploying, applying migrations and external messaging", () => {
    for (const d of [
      "mcp__github__merge_pull_request", "mcp__github__enable_pr_auto_merge", "mcp__github__pull_request_review_write",
      "mcp__github__create_or_update_file", "mcp__github__push_files", "mcp__github__delete_file",
      "mcp__Supabase__apply_migration", "mcp__Supabase__deploy_edge_function", "mcp__Supabase__merge_branch",
      "mcp__Supabase__create_edge_function_secret", "mcp__Slack", "mcp__Gmail", "mcp__Lovable", "mcp__Google_Drive",
      "Bash(gh pr merge:*)", "Bash(supabase:*)", "Bash(git push origin main:*)", "Bash(git push --force:*)",
    ]) expect(deny.has(d), d).toBe(true);
  });
  it("never allows anything that is denied, and allows no merge/deploy/message tool", () => {
    for (const a of allow) expect(deny.has(a), a).toBe(false);
    for (const a of allow) expect(a).not.toMatch(/merge|apply_migration|deploy|Slack|Gmail|Lovable|send_message|review_write/i);
  });
  it("registers the guard for writes, shell, live SQL and PR creation, and the session-start hook", () => {
    const pre = settings.hooks.PreToolUse[0];
    for (const t of ["Edit", "Write", "Bash", "mcp__Supabase__execute_sql", "mcp__github__create_pull_request"]) expect(pre.matcher.split("|")).toContain(t);
    expect(pre.hooks[0].command).toContain(".claude/hooks/guard.mjs");
    expect(settings.hooks.SessionStart[0].hooks[0].command).toContain("session-start.mjs");
    for (const f of [".claude/hooks/guard.mjs", ".claude/hooks/session-start.mjs"]) expect(existsSync(join(ROOT, f)), f).toBe(true);
  });
  it("does not install dependencies unconditionally at session start", () => {
    const hook = read(".claude/hooks/session-start.mjs");
    expect(hook).toContain('CLAUDE_CODE_REMOTE === "true"');
    expect(hook).toContain("package-lock.json");
    expect(hook).toMatch(/have === hash/);
  });
  it("gitignores per-user settings and agent state", () => {
    const gi = read(".gitignore");
    expect(gi).toContain(".claude/settings.local.json");
    expect(gi).toContain(".claude/state/");
  });
});

describe(".claude/agents", () => {
  const files = readdirSync(join(ROOT, ".claude/agents")).filter((f) => f.endsWith(".md"));
  const agents = Object.fromEntries(files.map((f) => [f.replace(/\.md$/, ""), frontmatter(read(`.claude/agents/${f}`))]));
  const tools = (n) => agents[n].fm.tools.split(",").map((s) => s.trim());

  it("defines exactly the six required specialists", () => {
    expect(Object.keys(agents).sort()).toEqual(["docs-curator", "explorer", "implementer", "migration-analyst", "reviewer", "test-debugger"]);
    for (const [n, a] of Object.entries(agents)) {
      expect(a.fm.name).toBe(n);
      expect(a.fm.description.length).toBeGreaterThan(40);
      expect(a.fm.tools, `${n} must list tools explicitly`).toBeTruthy();
    }
  });
  it("read-only roles have no edit tools and a read-only shell guard", () => {
    for (const n of ["explorer", "reviewer", "migration-analyst"]) {
      expect(tools(n)).not.toContain("Edit");
      expect(tools(n)).not.toContain("Write");
      expect(agents[n].raw).toContain("guard.mjs\" readonly-bash");
    }
  });
  it("write-capable roles are confined to their lane", () => {
    expect(agents["test-debugger"].raw).toContain('write-only "**/__tests__/**');
    expect(agents["test-debugger"].raw).not.toMatch(/write-only "[^"]*src\/(?!\*\*\/__tests__)/);
    expect(agents["docs-curator"].raw).toContain('write-only "docs/**,**/*.md"');
    expect(tools("docs-curator")).not.toContain("Bash");
  });
  it("no agent gets an MCP tool except the migration analyst's three read-only Supabase tools", () => {
    for (const n of Object.keys(agents)) {
      const mcp = tools(n).filter((t) => t.startsWith("mcp__"));
      if (n === "migration-analyst") expect(mcp.sort()).toEqual(["mcp__Supabase__get_advisors", "mcp__Supabase__list_migrations", "mcp__Supabase__list_tables"]);
      else expect(mcp, n).toEqual([]);
    }
  });
  it("prompts carry the non-negotiables", () => {
    expect(agents.implementer.body).toMatch(/CLAUDE_PROTECTED_AUTH/);
    expect(agents.implementer.body).toMatch(/never merge/i);
    expect(agents["test-debugger"].body).toMatch(/repair-ledger\.mjs/);
    expect(agents["test-debugger"].body).toMatch(/3|three/);
    expect(agents.reviewer.body).toMatch(/fresh|did not write/i);
    expect(agents["migration-analyst"].body).toMatch(/never apply/i);
  });
  it("the /feature command encodes the lifecycle, the repair cap and no-merge", () => {
    const c = read(".claude/commands/feature.md");
    for (const stage of ["Request", "Investigate", "Plan", "Implement", "Test", "Diagnose", "Repair", "Independent review", "Draft PR"]) expect(c).toContain(stage);
    expect(c).toMatch(/Maximum 3 repair cycles/);
    expect(c).toMatch(/Never merge/);
    expect(c).toMatch(/\*\*draft\*\*/);
  });
});

describe("CODEOWNERS and CI wiring", () => {
  it("every path glob in protected-paths.json is listed in CODEOWNERS, and the old entries are preserved", () => {
    const co = read(".github/CODEOWNERS");
    const owned = new Set(co.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split(/\s+/)[0].replace(/^\//, "")));
    const missing = rules.rules.flatMap((r) => r.patterns).filter((p) => !owned.has(p));
    expect(missing).toEqual([]);
    for (const old of ["supabase/functions/triggerCatchUpOnProfileCreate/**", "base44/functions/recurringBillingRun/**", "base44/functions/claimInvoiceNumber/**", "base44/_shared/computeAdmissionCatchUp.ts"]) expect(owned.has(old), old).toBe(true);
    for (const l of co.split("\n").filter((x) => x && !x.startsWith("#"))) expect(l).toMatch(/@\w+/);
  });
  it("ci.yml runs vitest, the build and the lint ratchet on pull requests, with a read-only token", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toContain("pull_request");
    expect(ci).toContain("npx vitest run");
    expect(ci).toContain("npm run build");
    expect(ci).toContain("node scripts/lint-ratchet.mjs");
    expect(ci).toMatch(/permissions:\s*\n\s*contents: read/);
    expect(ci).not.toMatch(/continue-on-error:\s*true/);
  });
  it("protected-paths.yml uses pull_request_target, checks out the BASE sha, never the PR head", () => {
    const wf = read(".github/workflows/protected-paths.yml");
    expect(wf).toContain("pull_request_target");
    expect(wf).toContain("github.event.pull_request.base.sha");
    expect(wf).not.toMatch(/ref:\s*\$\{\{\s*github\.event\.pull_request\.head/);
    expect(wf).not.toMatch(/npm (ci|install)/);
    expect(wf).toContain("scripts/check-protected-paths.mjs --ci");
    expect(wf).toMatch(/contents: read/);
    expect(wf).not.toMatch(/contents: write|pull-requests: write|issues: write/);
  });
  it("the lint baseline and protected check script exist and package scripts expose them", () => {
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.scripts["lint:ratchet"]).toContain("lint-ratchet.mjs");
    expect(pkg.scripts["check:protected"]).toContain("check-protected-paths.mjs");
    expect(Object.keys(pkg.dependencies).concat(Object.keys(pkg.devDependencies))).not.toContain("yaml");
  });
});
