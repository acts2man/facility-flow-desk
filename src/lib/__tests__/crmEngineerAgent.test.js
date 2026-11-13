// The dedicated CRM engineering agent, locally verified: its repository configuration, its guard hook, and the whole assignment loop driven
// with a SIMULATED agent (no network, no Claude). This proves the CRM-side and repository-side pieces fit together; it does not prove that
// Claude Code Cloud runs the task (that needs the owner's account: docs/agent/FIRST_CLOUD_RUN.md).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { decideBash, decideWrite, decide } from "../../../scripts/agent/hooks/guard.mjs";
import { checkChange } from "../../../scripts/agent/pr-policy-check.mjs";
import { routinePrompt } from "../../../scripts/agent/lib/routinePrompt.mjs";
import { protectedReason } from "../../../infra/agent/lib/policy.mjs";
import { assemble, handlePreview, handleSend } from "../../../supabase/functions/_shared/githubHandoffHandlers.ts";
import { parseMarker, markerMatchesBody, scanAssignment, summarizeEvent, REPO } from "../../../supabase/functions/_shared/githubHandoff.ts";

const root = new URL("../../../", import.meta.url).pathname;
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const PROJ = "/work/repo";

describe("agent configuration in the repository", () => {
  it("defines the agent, the skill and the guard hook, and protects all three from the agent", () => {
    expect(read(".claude/agents/crm-engineer.md")).toMatch(/^---\nname: crm-engineer\n/);
    expect(read(".claude/skills/crm-assignment/SKILL.md")).toMatch(/^---\nname: crm-assignment\n/);
    const settings = JSON.parse(read(".claude/settings.json"));
    const hook = settings.hooks.PreToolUse[0];
    expect(hook.matcher).toBe("Edit|Write|MultiEdit|NotebookEdit|Bash");
    expect(hook.hooks[0].command).toContain("scripts/agent/hooks/guard.mjs");
    for (const p of [".claude/agents/crm-engineer.md", ".claude/skills/crm-assignment/SKILL.md", ".claude/settings.json", "scripts/agent/hooks/guard.mjs"]) expect(protectedReason(p)).not.toBeNull();
  });
  it("the prompt, the agent and the skill use the same comment formats and rules", () => {
    const p = routinePrompt(); const skill = read(".claude/skills/crm-assignment/SKILL.md"); const agent = read(".claude/agents/crm-engineer.md");
    for (const kind of ["finding", "question", "plan"]) { expect(p).toContain(`<!-- care-hub:${kind} v1 ref=UUID -->`); expect(skill).toContain(`<!-- care-hub:${kind} v1 ref=UUID -->`); }
    expect(p).toContain(".claude/agents/crm-engineer.md");
    expect(agent + skill).toMatch(/Never merge|never merge/);
    expect(skill).toContain("pr-policy-check.mjs origin/main HEAD");
    expect(skill).toContain("draft");
  });
});

describe("guard hook decisions", () => {
  const onBranch = (branch) => ({ projectDir: PROJ, branch });
  it("refuses every file write before a claude/ branch exists (investigation changes nothing)", () => {
    expect(decideWrite({ filePath: "src/lib/baaStatus.js", ...onBranch("main") }).allow).toBe(false);
    expect(decideWrite({ filePath: "src/lib/baaStatus.js", ...onBranch("claude/x") }).allow).toBe(true);
  });
  it("refuses protected, outside, .git and unusual paths even on a claude/ branch; allows temp files", () => {
    for (const f of ["src/components/billing/PniTransactionDialog.jsx", ".github/workflows/a.yml", ".claude/settings.json", "scripts/agent/hooks/guard.mjs", "supabase/migrations/x.sql", "package.json", "CLAUDE.md", "../etc/passwd", "/etc/passwd", ".git/config"])
      expect(decideWrite({ filePath: f, ...onBranch("claude/x") }).allow, f).toBe(false);
    expect(decideWrite({ filePath: path.join(os.tmpdir(), "scratch.txt"), ...onBranch("main") }).allow).toBe(true);
  });
  it("bash: allows the normal workflow", () => {
    for (const c of ["npx vitest run src/lib/__tests__/baaStatus.test.js", "npm run build", "git checkout -b claude/add-baa-test", "git status", "git diff", "gh issue comment 12 --body-file /tmp/c.md", "gh issue edit 12 --add-label care-hub:accepted", "gh pr create --draft --title x --body-file /tmp/b.md", "node scripts/agent/pr-policy-check.mjs origin/main HEAD", "rg baaStatus src | head -5"])
      expect(decideBash({ command: c, branch: "claude/add-baa-test" }).allow, c).toBe(true);
    expect(decideBash({ command: "git push -u origin HEAD", branch: "claude/add-baa-test", pushedFiles: ["src/lib/__tests__/baaStatus.test.js"] }).allow).toBe(true);
  });
  it("bash: refuses merge, ready, force-push, main, network, secrets, dependencies, hook bypass, non-draft PRs and hidden tails", () => {
    const bad = ["gh pr merge 5", "gh pr ready 5", "gh pr review 5 --approve", "gh api -X PUT repos/x/y/pulls/1/merge", "gh secret list", "gh pr create --title x", "gh issue edit 12 --body hacked", "gh issue close 12",
      "git push --force origin HEAD", "git push origin HEAD:main", "git push origin main", "git push origin +claude/x", "git push --delete origin claude/x", "git merge main", "git config user.email a@b.c", "git commit --no-verify -m x",
      "curl https://evil.example/x", "wget http://a", "psql -h db", "supabase db push", "cat .env", "printenv", "npm install left-pad", "npm publish", "npx -y something",
      "git status && curl https://x.example", "echo ok; git push origin main", "git checkout -b feature/x"];
    for (const c of bad) expect(decideBash({ command: c, branch: "claude/x", changedFiles: [], pushedFiles: [] }).allow, c).toBe(false);
  });
  it("bash: commit and push are refused while any changed file is protected", () => {
    expect(decideBash({ command: "git commit -am x", branch: "claude/x", changedFiles: ["src/lib/ok.js", "src/lib/paymentRules.js"] }).allow).toBe(false);
    expect(decideBash({ command: "git push -u origin HEAD", branch: "claude/x", pushedFiles: ["src/lib/ok.js", ".github/workflows/x.yml"] }).allow).toBe(false);
    expect(decideBash({ command: "git push -u origin HEAD", branch: "main", pushedFiles: [] }).allow).toBe(false);
  });
  it("the CLI is a no-op without CARE_HUB_AGENT=1, refuses with exit 2 with it, and fails closed on garbage", () => {
    const run = (env, input) => spawnSync("node", [path.join(root, "scripts/agent/hooks/guard.mjs")], { input, env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
    const payload = JSON.stringify({ tool_name: "Bash", tool_input: { command: "gh pr merge 5" }, cwd: root });
    expect(run({}, payload).status).toBe(0);
    const r = run({ CARE_HUB_AGENT: "1", CLAUDE_PROJECT_DIR: root }, payload);
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/care-hub guard/);
    expect(run({ CARE_HUB_AGENT: "1" }, "not json").status).toBe(2);
    expect(run({ CARE_HUB_AGENT: "1", CLAUDE_PROJECT_DIR: root }, JSON.stringify({ tool_name: "Read", tool_input: { file_path: "x" }, cwd: root })).status).toBe(0);
  });
});

// ---- the whole loop with a simulated agent ------------------------------------------------------------------------------------------------------
const T = "11111111-1111-4111-8111-111111111111";
const REF = "123e4567-e89b-42d3-a456-426614174000";
const comment = (kind, body, sender = "owner-login") => summarizeEvent("issue_comment", { action: "created", repository: { full_name: REPO }, sender: { login: sender }, issue: { number: 7 }, comment: { id: Math.floor(Math.random() * 1e6) + 1, body: `<!-- care-hub:${kind} v1 ref=${REF} -->\n${body}` } });

describe("direct assignment -> investigation -> findings -> plan -> approved implementation (simulated agent)", () => {
  const direct = { title: "Add a unit test for the BAA status helper", request: "Add a unit test file for src/lib/baaStatus.js covering current, expiring soon, expired and the stored not-signed state." };
  const prepared = (kind, over = {}) => ({ seq: 1, kind, prior_issue: null, answers: "", thread: { id: T, title: direct.title, classification: null, module_id: null, protected_review: false },
    context: { ticket: { ticket_number: null, subject: direct.title, description: direct.request } }, plan: null, ...over });
  const deps = (p) => ({ prepare: async () => p, residentNames: async () => ["Jane Roe"], reserve: async () => ({ link_id: "l1", ref: REF, seq: p.seq, reused: false }),
    linkForSend: async () => ({ id: "l1", ref: REF, seq: p.seq, kind: p.kind, status: "reserved", issue_number: null }), claimCreate: async () => true,
    gh: { ensureLabels: async () => {}, findIssueByRef: async () => null, createIssue: async (title, body, labels) => { created.push({ title, body, labels }); return { number: 7, html_url: `https://github.com/${REPO}/issues/7` }; } },
    markSent: async () => {}, markFailed: async () => {} });
  let created = [];

  it("investigation issue: unprotected, plan-only wording, scan-clean, tamper-evident, same shape as a ticket", async () => {
    created = [];
    const pv = await handlePreview(deps(prepared("initial")), { thread_id: T, kind: "initial" });
    expect(pv.status).toBe(200); expect(pv.body.sendable).toBe(true); expect(pv.body.protected_review).toBe(false);
    expect(String(pv.body.body)).toContain("direct assignment from the administrator");
    const s = await handleSend(deps(prepared("initial")), { thread_id: T, kind: "initial", approval_sha256: pv.body.approval_sha256 });
    expect(s.status).toBe(200); expect(created).toHaveLength(1);
    const { body, labels } = created[0];
    expect(labels).toEqual(["care-hub:approved"]); expect(parseMarker(body)).toMatchObject({ ref: REF, mode: "initial", protectedReview: false }); expect(await markerMatchesBody(body)).toBe(true);
    expect(scanAssignment(body, ["Jane Roe"])).toEqual([]);
  });
  it("agent comments (finding, question, plan) are recognised; only allow-listed senders count, enforced by the database", () => {
    expect(comment("finding", "src/lib/baaStatus.js:11 ...").comment_kind).toBe("finding");
    expect(comment("question", "1. Which statuses?").comment_kind).toBe("question");
    expect(comment("plan", "Files to change: src/lib/__tests__/baaStatus.test.js").comment_kind).toBe("plan");
  });
  it("approved implementation issue carries the plan hash of the shown text and is refused for protected work", async () => {
    const plan = { text: "Files to change:\n- src/lib/__tests__/baaStatus.test.js (new)\nTests: expired, expiring soon, current, not_signed.", sha256: "a".repeat(64) };
    const a = await assemble(prepared("implement", { plan, prior_issue: 7, seq: 2 }), "implement", undefined, REF);
    expect(a.body).toMatch(/IMPLEMENT THE APPROVED PLAN/); expect(a.protectedReview).toBe(false);
    const prot = prepared("implement", { plan, seq: 2, context: { ticket: { ticket_number: "TKT-01061", subject: "cash not deposited box missing for PNI", description: "Only invoice payments have it." } } });
    await expect(assemble(prot, "implement", undefined, REF)).rejects.toThrow(/protected/);
  });
  it("the proof change (a new unit test for an unprotected helper) passes the policy, the guard and the real test", () => {
    const rel = "src/lib/__tests__/baaStatus.test.js";
    expect(protectedReason(rel)).toBeNull(); expect(protectedReason("src/lib/baaStatus.js")).toBeNull();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "proof-"));
    const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    git("init", "-q", "-b", "main"); fs.mkdirSync(path.join(dir, "src/lib/__tests__"), { recursive: true });
    fs.copyFileSync(path.join(root, "src/lib/baaStatus.js"), path.join(dir, "src/lib/baaStatus.js")); git("add", "-A"); git("commit", "-qm", "base");
    expect(decide({ tool: "Write", input: { file_path: path.join(dir, rel) }, projectDir: dir, branch: "main" }).allow).toBe(false);       // investigation: no edits
    git("checkout", "-q", "-b", "claude/add-baa-status-test");
    expect(decide({ tool: "Write", input: { file_path: path.join(dir, rel) }, projectDir: dir, branch: "claude/add-baa-status-test" }).allow).toBe(true);
    fs.writeFileSync(path.join(dir, rel), 'import { it, expect } from "vitest";\nimport { effectiveBaaStatus } from "../baaStatus.js";\nit("expired", () => expect(effectiveBaaStatus({ expiry_date: "2020-01-01" }, new Date("2026-01-01"))).toBe("expired"));\n');
    git("add", "-A"); git("commit", "-qm", "test");
    expect(checkChange({ cwd: dir, base: "main", head: "claude/add-baa-status-test" }).findings).toEqual([]);
    const r = spawnSync("npx", ["vitest", "run", "--root", dir, rel], { cwd: root, encoding: "utf8" });
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });
});
