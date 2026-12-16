// Auto-merge of Claude session pull requests (eligible by default; `hold` or draft opts out) (scripts/agent/lib/autoMergePolicy.mjs) and the workflow that runs it.
// No network: every fact is a plain object.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { AUTO_MERGE, decideAutoMerge, summarizeChecks, isAutoMergeCandidate } from "../../../scripts/agent/lib/autoMergePolicy.mjs";

const ROOT = path.resolve(__dirname, "../../..");
const REPO = "acts2man/facility-flow-desk";
const SHA = "a".repeat(40);
const run = (name, conclusion = "success", id = 1, status = "completed") => ({ id, name, status, conclusion });
const green = () => [
  ...AUTO_MERGE.requiredChecks.map((n, i) => run(n, "success", 10 + i)),
  run("verify (SQL only — does NOT catch permission errors)", "success", 20),
  run("Header rules - sacramentocrm", "neutral", 21),
  run("Supabase Preview", "skipped", 22),
  run("care-hub protected-code review required (fails when protected files change)", "skipped", 23),
];
const facts = (over = {}) => ({
  repo: REPO, owner: "acts2man", filesComplete: true, files: ["src/pages/Thing.jsx", "docs/CRM_MAP.md"],
  checks: green(), statuses: [{ context: "netlify/sacramentocrm/deploy-preview", state: "success" }],
  ...over,
  pr: { state: "open", draft: false, base_ref: "main", head_repo: REPO, head_ref: "claude/project-thread-x", head_sha: SHA, user: "acts2man",
    labels: [], body: "_Requested by **Troy** · [project thread](https://claude.ai/code/project/chan_01BBSp2khKDvoXQK8gh3mtky?thread=x)_\nsummary", mergeable: true, mergeable_state: "clean", ...(over.pr ?? {}) },
});
const decide = (over) => decideAutoMerge(facts(over));

describe("merges a green Claude session pull request unless it is held", () => {
  it("everything green -> merge", () => expect(decide()).toEqual({ action: "merge", reasons: [] }));

  it("a FAILED protected-code review does not hold it (the owner's standing approval covers protected files)", () => {
    const checks = [...green(), run("care-hub protected-code review required (fails when protected files change)", "failure", 99)];
    expect(decide({ checks, files: ["CLAUDE.md", "supabase/migrations/20990101000000_x.sql"] }).action).toBe("merge");
  });

  it("this project's upgraded thread link counts too (both ids are this project)", () => {
    const body = "_Requested by **Troy** · [project thread](https://claude.ai/code/project/chan_013QVNQ1ZG2xk6YWQLZHTA2h?thread=y)_\nsummary";
    expect(decide({ pr: { body } })).toEqual({ action: "merge", reasons: [] });
  });

  it.each([
    ["a hold label", { pr: { labels: ["hold"] } }],
    ["another Claude project's PR (no project link)", { pr: { body: "summary from another project" } }],
    ["another project's link", { pr: { body: "https://claude.ai/code/project/chan_SOMEONEELSE?thread=y" } }],
    ["a hold label among others", { pr: { labels: ["automerge", "hold"] } }],
    ["a draft", { pr: { draft: true } }],
    ["another base", { pr: { base_ref: "release" } }],
    ["a fork", { pr: { head_repo: "someone/facility-flow-desk" } }],
    ["not a claude/ branch", { pr: { head_ref: "fix/x" } }],
    ["opened by someone else", { pr: { user: "stranger" } }],
    ["opened by an unknown owner", { owner: null }],
    ["an AI Developer assignment (release gate owns it)", { pr: { body: "x\ncare-hub-ref: 123e4567-e89b-42d3-a456-426614174000\n" } }],
    ["a workflow change", { files: [".github/workflows/care-hub-pr.yml"] }],
    ["a change to the auto-merge itself", { files: ["scripts/agent/lib/autoMergePolicy.mjs"] }],
    ["an incomplete file list", { filesComplete: false }],
    ["merge conflicts", { pr: { mergeable: false, mergeable_state: "dirty" } }],
    ["failing tests", { checks: [...green().filter((c) => c.name !== "care-hub tests (vitest and build)"), run("care-hub tests (vitest and build)", "failure", 50)] }],
    ["a failing extra check", { checks: [...green(), run("PNI cash: targeted regression + build", "failure", 51)] }],
    ["a cancelled required check", { checks: [...green().filter((c) => c.name !== "lint (migration guards)"), run("lint (migration guards)", "cancelled", 52)] }],
    ["a failed deploy preview", { statuses: [{ context: "netlify/sacramentocrm/deploy-preview", state: "failure" }] }],
  ])("skips %s", (_why, over) => expect(decide(over).action).toBe("skip"));

  it.each([
    ["a required check not reported yet", { checks: green().filter((c) => c.name !== "lint (fetch-limit guard)") }],
    ["tests still running", { checks: [...green().filter((c) => c.name !== "care-hub tests (vitest and build)"), run("care-hub tests (vitest and build)", null, 60, "in_progress")] }],
    ["the deploy preview still building", { statuses: [{ context: "netlify/sacramentocrm/deploy-preview", state: "pending" }] }],
    ["mergeability not known yet", { pr: { mergeable: null } }],
  ])("waits for %s", (_why, over) => expect(decide(over).action).toBe("wait"));

  it("a skipped tests run does not count as passed tests", () => {
    const checks = [...green().filter((c) => c.name !== "care-hub tests (vitest and build)"), run("care-hub tests (vitest and build)", "skipped", 70)];
    expect(decide({ checks }).action).toBe("skip");
  });

  it("a successful re-run supersedes an earlier failure of the same check", () => {
    expect(summarizeChecks([run("x", "failure", 1), run("x", "success", 2)])).toEqual([{ name: "x", state: "success" }]);
  });

  it("needs no label: any other label (or the old automerge one) changes nothing", () => {
    expect(decide({ pr: { labels: ["automerge", "enhancement"] } }).action).toBe("merge");
  });

  it("claude/ branches of this repository are candidates unless held or draft", () => {
    const pr = facts().pr;
    expect(isAutoMergeCandidate(pr, REPO)).toBe(true);
    expect(isAutoMergeCandidate({ ...pr, labels: ["hold"] }, REPO)).toBe(false);
    expect(isAutoMergeCandidate({ ...pr, draft: true }, REPO)).toBe(false);
    expect(isAutoMergeCandidate({ ...pr, body: "no project link" }, REPO)).toBe(false);
    expect(isAutoMergeCandidate({ ...pr, head_ref: "fix/x" }, REPO)).toBe(false);
    expect(isAutoMergeCandidate({ ...pr, head_repo: "x/y" }, REPO)).toBe(false);
  });
});

describe("the workflow is trusted code only", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/pr-automation.yml"), "utf8");
  const script = fs.readFileSync(path.join(ROOT, "scripts/agent/pr-automation.mjs"), "utf8");

  it("never runs on a pull_request event and checks out the default branch", () => {
    const on = wf.slice(wf.indexOf("\non:"), wf.indexOf("\nconcurrency:"));
    expect(on).not.toMatch(/^\s+pull_request(_target)?:/m);
    expect(wf).toContain("ref: ${{ github.event.repository.default_branch }}");
  });

  it("installs and executes nothing from a pull request", () => {
    expect(wf).not.toMatch(/npm (ci|install)|npx|vitest/);
    expect(script).not.toMatch(/npm (ci|install)|npx/);
  });

  it("publishes the protected-code review under the exact name the CRM and the release gate read", () => {
    expect(script).toContain('"care-hub protected-code review required (fails when protected files change)"');
    expect(script).toContain("scripts/agent/pr-policy-check.mjs");
  });

  it("merges only the head commit it evaluated", () => {
    expect(script).toMatch(/merge_method: AUTO_MERGE\.mergeMethod, sha: pr\.head_sha/);
  });
});
