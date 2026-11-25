import assert from "node:assert/strict";
import test from "node:test";
import { parseGitHubUserIds, protectedReviewApproved } from "../lib/protectedReview.mjs";
import { checkGitHubMaintenanceReview } from "../lib/protectedReviewGitHub.mjs";

const head = "a".repeat(40);
const base = "b".repeat(40);
const repo = { id: 15 };
const pull = { state: "open", draft: false, base: { sha: base, ref: "main", repo },
  head: { sha: head, ref: "fix/maintenance", repo }, body: "", user: { id: 1 } };
const review = (id, state = "APPROVED", commit_id = head) => ({
  user: { id, type: "User" }, state, commit_id, body: `care-hub-reviewed-base: ${base}`,
});
const approved = (reviews, overrides = {}) => protectedReviewApproved({
  pull, reviews, base, head, reviewerIds: [1, 2, 3], agentIds: [2], ...overrides,
});

test("requires an independent reviewer for the exact head", () => {
  assert.equal(approved([review(3)]), true);
  assert.equal(approved([review(1), review(2), review(4)]), false);
  assert.equal(approved([review(3, "APPROVED", "b".repeat(40))]), false);
  assert.equal(approved([{ ...review(3), body: "Looks good" }]), false);
  assert.equal(approved([review(3)], { pull: { ...pull, base: { ...pull.base, sha: "c".repeat(40) } } }), false);
  assert.equal(approved([review(3)], { agentIds: [] }), false);
  assert.equal(approved([{ ...review(3), user: { id: 3, type: "Bot" } }]), false);
});

test("uses the latest decision and honors dismissal and requests for changes", () => {
  assert.equal(approved([review(3), review(3, "COMMENTED")]), true);
  assert.equal(approved([review(3), review(3, "DISMISSED")]), false);
  assert.equal(approved([review(3), review(3, "CHANGES_REQUESTED")]), false);
  assert.equal(approved([review(3), review(4, "CHANGES_REQUESTED")], { reviewerIds: [3, 4] }), false);
});

test("keeps assignment PRs, draft PRs and moving heads out of manual maintenance", () => {
  assert.equal(approved([review(3)], { pull: { ...pull, body: "care-hub-ref: assignment" } }), false);
  assert.equal(approved([review(3)], { pull: { ...pull, draft: true } }), false);
  assert.equal(approved([review(3)], { pull: { ...pull, head: { ...pull.head, ref: "claude/run" } } }), false);
  assert.equal(approved([review(3)], { pull: { ...pull, head: { ...pull.head, sha: "b".repeat(40) } } }), false);
});

test("fails closed on missing or invalid identity configuration", () => {
  assert.deepEqual(parseGitHubUserIds("32,47"), [32, 47]);
  for (const value of [undefined, "", "32,agent", "0", "32,9007199254740993"]) {
    assert.deepEqual(parseGitHubUserIds(value), []);
  }
});

test("looks up current review evidence only in trusted CI and fails closed on API errors", async () => {
  const env = {
    GITHUB_EVENT_NAME: "pull_request_target", GITHUB_REPOSITORY: "owner/repo",
    CARE_HUB_PR_NUMBER: "10", CARE_HUB_REVIEW_TOKEN: "test-value",
    CARE_HUB_PROTECTED_REVIEWER_IDS: "3", CARE_HUB_AGENT_USER_IDS: "2",
  };
  const request = async (url) => ({ ok: true, json: async () => url.includes("/reviews?") ? [review(3)] : pull });
  const input = { findings: [{ rule: "hard-deny" }], base, head, env, request };
  assert.equal(await checkGitHubMaintenanceReview(input), true);
  assert.equal(await checkGitHubMaintenanceReview({ ...input, env: { ...env, GITHUB_EVENT_NAME: "pull_request" } }), false);
  assert.equal(await checkGitHubMaintenanceReview({ ...input, findings: [{ rule: "unusual-path" }] }), false);
  assert.equal(await checkGitHubMaintenanceReview({ ...input, request: async () => ({ ok: false }) }), false);
  assert.equal(await checkGitHubMaintenanceReview({ ...input, request: async () => ({ ok: true, json: async () => Array(100).fill(review(3)) }) }), false);
});
