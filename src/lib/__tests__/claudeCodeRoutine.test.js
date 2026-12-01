// Pins the Claude Code scheduled-task workflow: the prompt, the CI job names the CRM listens for, the protected-path check, and the
// synthetic TKT-01061 walk-through (missing Cash Not Deposited checkbox in PNI payment entry).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { routinePrompt, BEGIN, END } from "../../../scripts/agent/lib/routinePrompt.mjs";
import { checkChange } from "../../../scripts/agent/pr-policy-check.mjs";
import { protectedReason } from "../../../infra/agent/lib/policy.mjs";
import { CHECK_TESTS, CHECK_POLICY, ALL_LABELS, buildAssignment, summarizeEvent, scanAssignment, parseMarker, markerMatchesBody } from "../../../supabase/functions/_shared/githubHandoff.ts";
import { identifyModule, touchesProtectedModule } from "../../../supabase/functions/_shared/triageClassification.ts";

const read = (p) => fs.readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const REF = "123e4567-e89b-42d3-a456-426614174000";

describe("scheduled-task prompt", () => {
  it("the document embeds exactly the generated prompt", () => {
    const doc = read("docs/agent/CLAUDE_CODE_SCHEDULED_TASK.md");
    const block = doc.slice(doc.indexOf(BEGIN) + BEGIN.length, doc.indexOf(END));
    expect(block.replace(/^\s*```text\n/, "").replace(/\n```\s*$/, "")).toBe(routinePrompt());
  });
  it("only mentions care-hub labels the CRM knows", () => {
    for (const l of routinePrompt().match(/care-hub:[a-z0-9-]+/g) ?? []) {
      if (/^care-hub:(v1|plan|question|finding|result)$/.test(l)) continue;
      expect(ALL_LABELS).toContain(l);
    }
  });
  it("forbids merging, deploying and protected implementation, and uses the comment markers the webhook parses", () => {
    const p = routinePrompt();
    expect(p).toMatch(/Never merge/);
    expect(p).toMatch(/never deploy/);
    expect(p).toMatch(/protected=1/);
    const s = (body) => summarizeEvent("issue_comment", { action: "created", repository: { full_name: "acts2man/facility-flow-desk" }, sender: { login: "o" }, issue: { number: 5 }, comment: { id: 9, body } });
    expect(s(`<!-- care-hub:plan v1 ref=${REF} -->\nPlan`).comment_kind).toBe("plan");
    expect(s(`<!-- care-hub:question v1 ref=${REF} -->\nQ`).comment_kind).toBe("question");
    expect(p).toContain("<!-- care-hub:plan v1 ref=UUID -->");
    expect(p).toContain("<!-- care-hub:question v1 ref=UUID -->");
  });
  it("defines the autonomous cycle: one approval, bounded repair, blockers, scope, result comment, and keeps every hard rule", () => {
    const p = routinePrompt();
    expect(p).toContain("mode=autonomous|initial|followup|implement|assess");
    expect(p).toContain("implement the recorded assessment's acceptance criteria");
    expect(p).toContain("would alter automatic billing");
    expect(p).toContain("Existing manual payment actions can be eligible");
    expect(p).toMatch(/with no further approval/); expect(p).toMatch(/At most 3 repair rounds/); expect(p).toMatch(/at most 15 files/);
    expect(p).toContain("<!-- care-hub:result v1 ref=UUID -->"); expect(p).toMatch(/genuine blocker/); expect(p).toMatch(/never weaken, skip or delete a test/i);
    expect(p).toMatch(/Never talk yourself into a protected change/); expect(p).toMatch(/Never merge, never mark a pull request ready/);
    expect(p).toMatch(/must NOT|no branch, no pull request/);
  });
  it("contains no credential-looking text", () => {
    expect(scanAssignment(routinePrompt(), [])).toEqual([]);
  });
});

describe("workflow file", () => {
  const wf = read(".github/workflows/care-hub-pr.yml");
  it("job names equal the constants the CRM matches", () => {
    expect(wf).toContain(`name: ${CHECK_POLICY}`);
    expect(wf).toContain(`name: ${CHECK_TESTS}`);
  });
  it("the policy job uses the base branch scripts (pull_request_target) and never runs PR code", () => {
    expect(wf).toMatch(/pull_request_target/);
    expect(wf).not.toMatch(/npm (ci|install)(?![^\n]*--ignore-scripts)[^\n]*\n[^\n]*policy/);
  });
});

describe("TKT-01061 (synthetic, redacted)", () => {
  const ticket = { category: "billing_invoicing", subject: "cash not deposited box missing for PNI", description: "Only invoice payments have the Cash Not Deposited checkbox. Please add it to PNI payment entry.", page_context: { referrerPath: "/residents" } };
  it("is identified as billing/payment entry, not Dashboard, and is protected", () => {
    const m = identifyModule(ticket);
    expect(m.primary.module.id).toBe("billing_invoicing");
    expect(m.primary.module.id).not.toBe("dashboard");
    expect(touchesProtectedModule(ticket)).toBe(true);
    expect(m.primary.module.files).toContain("src/components/billing/PniTransactionDialog.jsx");
  });
  it("produces a plan-only, scan-clean assignment and refuses implementation", async () => {
    const base = { ref: REF, seq: 1, ticketNumber: "TKT-01061", moduleId: "billing_invoicing", classification: "missing_feature", protectedReview: true, subject: ticket.subject, report: ticket.description };
    const a = await buildAssignment({ ...base, kind: "initial" });
    expect(a.body).toMatch(/PROTECTED/);
    expect(a.body).toContain("Do not change any file");
    expect(a.body).toContain("src/components/billing/PniTransactionDialog.jsx");
    expect(scanAssignment(a.title + "\n" + a.body, [])).toEqual([]);
    expect(await markerMatchesBody(a.body)).toBe(true);
    expect(parseMarker(a.body).protectedReview).toBe(true);
    await expect(buildAssignment({ ...base, kind: "implement", plan: { text: "p", sha256: "a".repeat(64) } })).rejects.toThrow(/protected/);
  });
  it("any pull request touching the PNI dialog is flagged for human review", () => {
    expect(protectedReason("src/components/billing/PniTransactionDialog.jsx")).not.toBeNull();
    expect(protectedReason("src/lib/pniDepositState.js")).not.toBeNull();
  });
  it("a PR that edits protected files fails the policy check (real git repo)", () => {
    const dir = fs.mkdtempSync(new URL("file:///tmp/").pathname + "tkt-");
    const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    git("init", "-q", "-b", "main");
    fs.mkdirSync(`${dir}/src/components/billing`, { recursive: true });
    fs.mkdirSync(`${dir}/src/components/widgets`, { recursive: true });
    fs.writeFileSync(`${dir}/src/components/billing/PniTransactionDialog.jsx`, "a\n");
    fs.writeFileSync(`${dir}/src/components/widgets/Hello.jsx`, "a\n");
    git("add", "-A"); git("commit", "-qm", "base");
    git("checkout", "-q", "-b", "claude/x");
    fs.writeFileSync(`${dir}/src/components/widgets/Hello.jsx`, "b\n");
    git("commit", "-qam", "ok");
    expect(checkChange({ cwd: dir, base: "main", head: "claude/x" }).findings).toEqual([]);
    fs.writeFileSync(`${dir}/src/components/billing/PniTransactionDialog.jsx`, "b\n");
    git("commit", "-qam", "protected");
    const r = checkChange({ cwd: dir, base: "main", head: "claude/x" });
    expect(r.findings.map((f) => f.path)).toEqual(["src/components/billing/PniTransactionDialog.jsx"]);
  });
  it("the pre-fix snapshot really lacks the checkbox the ticket asks for (when history is available)", () => {
    let old = null;
    try { old = execFileSync("git", ["show", "21da1afb^:src/components/billing/PniTransactionDialog.jsx"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { /* shallow clone */ }
    if (old === null) return;
    expect(old).not.toMatch(/cashNotDeposited/);
  });
});

describe("workflow behaviour", async () => {
  const yaml = (await import("js-yaml")).default;
  const wf = yaml.load(read(".github/workflows/care-hub-pr.yml"));
  // CHANGED 2026-11-22 (issue #1081). This test used to assert that BOTH jobs were scoped to a care-hub-ref body or a claude/ branch.
  // That scoping was the defect: a pull request from any other branch skipped the protected-code job, and a skipped check is neither a
  // pass nor a fail, so it reported mergeable_state: clean while changing protected files. The policy job is now unconditional on the
  // branch; only the expensive tests job stays scoped, for Actions minutes. Behaviour of the gate itself: protectedCodeGate.test.js.
  it("the protected-code job is NOT scoped by branch name or PR body", () => {
    const cond = wf.jobs.policy.if ?? "";
    expect(cond).not.toContain("care-hub-ref:");
    expect(cond).not.toContain("head.ref");
    expect(cond).not.toContain("claude/");
  });
  it("the tests job is still scoped to agent pull requests, for cost", () => {
    expect(wf.jobs.tests.if).toContain("care-hub-ref:");
    expect(wf.jobs.tests.if).toContain("startsWith(github.event.pull_request.head.ref, 'claude/')");
  });
  it("the protected-code job runs only on pull_request_target, never installs or executes pull request code, and has no secrets", () => {
    const job = wf.jobs.policy; const text = JSON.stringify(job);
    expect(job.if).toContain("pull_request_target");
    expect(text).not.toMatch(/secrets\./);
    expect(text).not.toMatch(/npm |npx |yarn|pnpm/);
    for (const st of job.steps) if (st.uses) expect(st.with?.ref).toBeUndefined();   // checks out the default branch, not the pull request
    expect(job.permissions).toEqual({ contents: "read" });
  });
  it("the tests job runs on pull_request only, read-only token, no secrets, no lifecycle scripts", () => {
    const job = wf.jobs.tests; const text = JSON.stringify(job);
    expect(job.if).toContain("github.event_name == 'pull_request'");
    expect(text).not.toMatch(/secrets\./);
    expect(text).toContain("npm ci --ignore-scripts");
    expect(job.permissions).toEqual({ contents: "read" });
    expect(wf.permissions).toEqual({ contents: "read" });
  });
});

describe("pr-policy-check CLI (the exact command the workflow runs)", () => {
  const run = (dir, ...a) => { try { return { code: 0, out: execFileSync("node", [new URL("../../../scripts/agent/pr-policy-check.mjs", import.meta.url).pathname, ...a], { cwd: dir, encoding: "utf8" }) }; } catch (e) { return { code: e.status, out: String(e.stdout) }; } };
  it("exits 0 for an ordinary change and 1 (listing the file) for a protected one", () => {
    const dir = fs.mkdtempSync("/tmp/cli-");
    const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    git("init", "-q", "-b", "main"); fs.mkdirSync(`${dir}/src/components/widgets`, { recursive: true }); fs.writeFileSync(`${dir}/src/components/widgets/A.jsx`, "a\n");
    git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-q", "-b", "claude/t");
    fs.writeFileSync(`${dir}/src/components/widgets/A.jsx`, "b\n"); git("commit", "-qam", "ok");
    expect(run(dir, "main", "claude/t").code).toBe(0);
    fs.mkdirSync(`${dir}/.github/workflows`, { recursive: true }); fs.writeFileSync(`${dir}/.github/workflows/x.yml`, "x\n");
    git("add", "-A"); git("commit", "-qm", "workflow");
    const r = run(dir, "main", "claude/t");
    expect(r.code).toBe(1); expect(r.out).toContain("PROTECTED .github/workflows/x.yml"); expect(r.out).toContain("protected-files: 1");
    expect(run(dir, "main; rm -rf /", "claude/t").code).toBe(64);
  });
});
