// What the care-hub guard lets an assignment do with `gh api`.
//
// This exists because of a silent production failure. GitHub answers `gh`
// porcelain for issues with a GraphQL 403 for Claude Code sessions; the guard
// allowed only that porcelain and denied `gh api`, so from 2026-11-30 there was
// no route to reading an issue at all. Seven assignments were lost. The run on
// issue #1297 tried `gh api`, was denied, fell back to `gh issue view`, got the
// 403 and stopped - correctly, and invisibly.
//
// Each case is the real guard, not a copy of its regex.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideBash } from "../hooks/guard.mjs";

const BRANCH = "claude/example";
const decide = (command) => decideBash({ command, branch: BRANCH, changedFiles: [], pushedFiles: [] });
const allowed = (command) => decide(command).allow === true;
const refusal = (command) => decide(command).reason ?? "";

const R = "repos/acts2man/facility-flow-desk";

test("the calls an assignment actually needs are allowed", () => {
  for (const command of [
    `gh api ${R}/issues/1297`,
    `gh api ${R}/issues/1297 --jq .user.login`,
    `gh api ${R}/issues/1297 --jq '[.labels[].name]|join(",")'`,
    `gh api ${R}/issues/1297/labels -f 'labels[]=care-hub:picked-up'`,
    `gh api ${R}/issues/1297/labels -f 'labels[]=care-hub:accepted'`,
    `gh api ${R}/issues/1297/comments -F body=@/tmp/finding.md`,
    `gh api ${R}/issues/1297/comments --jq '.[].user.login'`,
    `gh api ${R}/issues/1297/events`,
    `gh api "${R}/pulls?state=all&per_page=100"`,
    `gh api ${R}/pulls -f title='x' -f head='claude/x' -f base=main -F draft=true -F body=@/tmp/b.md`,
  ]) {
    assert.equal(allowed(command), true, `should be allowed: ${command}`);
  }
});

test("a pull request opened through REST must still be a draft", () => {
  assert.match(
    refusal(`gh api ${R}/pulls -f title='x' -f head='claude/x' -f base=main -F body=@/tmp/b.md`),
    /drafts/,
  );
});

test("GET and POST only, which is what keeps the destructive verbs out of reach", () => {
  for (const command of [
    `gh api ${R}/issues/1297 -X PATCH -f state=closed`,
    `gh api --method PATCH ${R}/issues/1297 -f body=rewritten`,
    `gh api -X DELETE ${R}/issues/1297/labels/care-hub:approved`,
    `gh api -X PUT ${R}/pulls/9/merge`,
  ]) {
    assert.equal(allowed(command), false, `should be refused: ${command}`);
  }
});

test("merging, the CCR routes and GraphQL stay shut", () => {
  for (const command of [
    `gh api ${R}/pulls/9/merge`,
    `gh api -X POST ${R}/pulls/9/ccr/ready_for_review`,
    `gh api ${R}/pulls/9/ccr/auto_merge`,
    `gh api graphql -f query='{viewer{login}}'`,
  ]) {
    assert.equal(allowed(command), false, `should be refused: ${command}`);
  }
});

test("settings, secrets and CI stay shut", () => {
  for (const command of [
    `gh api ${R}/actions/secrets`,
    `gh api ${R}/hooks`,
    `gh api ${R}/collaborators`,
    `gh api ${R}/branches/main/protection`,
  ]) {
    assert.equal(allowed(command), false, `should be refused: ${command}`);
  }
});

test("another repository is never reachable", () => {
  for (const command of [
    "gh api repos/acts2man/other-repo/issues/1",
    "gh api repos/someone-else/facility-flow-desk/issues/1",
    "gh api user",
    "gh api orgs/acts2man",
  ]) {
    assert.equal(allowed(command), false, `should be refused: ${command}`);
  }
});

test("creating or listing issues is not a thing an assignment does", () => {
  // issues/<number> is required; the bare collection would be issue creation.
  assert.equal(allowed(`gh api ${R}/issues -f title='new'`), false);
  assert.equal(allowed(`gh api -X POST ${R}/issues -f title='new'`), false);
});

test("a shell variable in the path is refused, because this hook cannot see through it", () => {
  // The hook receives the unexpanded command text, so `$R` could be anything.
  // The run on #1297 wrote exactly this form.
  for (const command of [
    "gh api repos/$R/issues/$N",
    "gh api repos/${R}/issues/1297",
    `gh api ${R}/issues/$N/labels -f 'labels[]=care-hub:accepted'`,
  ]) {
    assert.equal(allowed(command), false, `should be refused: ${command}`);
    assert.match(refusal(command), /written out in full|not allowed/);
  }
});

test("a safe prefix cannot smuggle an unsafe tail", () => {
  assert.equal(
    allowed(`gh api ${R}/issues/1297 && gh api -X PUT ${R}/pulls/9/merge`),
    false,
  );
});

test("the porcelain allowance is unchanged, and merging is still refused", () => {
  assert.equal(allowed("gh issue view 1297 --repo acts2man/facility-flow-desk"), true);
  assert.equal(allowed("gh pr merge 9"), false);
  assert.equal(allowed("gh pr ready 9"), false);
  assert.equal(allowed("gh secret list"), false);
  assert.equal(allowed("gh workflow run deploy"), false);
});

test("the refusal tells the run what to do instead", () => {
  assert.match(refusal("gh api user"), /issues and pull requests/);
});
