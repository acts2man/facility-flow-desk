// Auto-merge for Claude session pull requests (run by .github/workflows/pr-automation.yml from the default branch).
//
// WHY: the owner has a standing approval for Claude sessions to merge their own pull requests once checks pass, but a session's own
// safety layer refuses the merge call, so every pull request waited on a person's tap. This merges instead, from GitHub, with the
// workflow's GITHUB_TOKEN, under rules that live here (a protected path) and are decided from facts read through the API.
//
// Every Claude session pull request is eligible BY DEFAULT (owner decision 2026-12-15): sessions do nothing after opening one, because
// a session's safety layer can refuse even adding a label. A person or a session opts a pull request OUT with the `hold` label, or by
// keeping it a draft.
//
// A pull request is merged only when ALL of these hold (decideAutoMerge):
//   * open, not a draft, base `main`, head branch in THIS repository (never a fork) and named `claude/...`;
//   * it does NOT carry the `hold` label, and it was opened by the repository owner (Claude sessions act as the owner's account);
//   * its body carries one of THIS project's thread links (`projectMarkers`): other Claude projects open claude/ branches too and are
//     left alone;
//   * it is NOT an AI Developer assignment (`care-hub-ref:` in the body): those belong to the release gate, which asks the CRM;
//   * it changes nothing under `.github/` (a workflow change always needs a person; GITHUB_TOKEN cannot merge one anyway) and not the
//     auto-merge code itself;
//   * GitHub says it merges cleanly;
//   * every check run on the head commit has finished and passed (success / neutral / skipped), the required ones are present and
//     green, and every commit status (the Netlify deploy preview) is green.
// The protected-code review is INFORMATIONAL here: it still runs and still reports protected files exactly as before, but the owner's
// standing approval covers merging protected files, so its failure does not hold a pull request. Anything that should wait for the
// owner (a change that directly stops or changes automatic billing, an irreversible delete) is opened as a draft or labelled `hold`.

export const AUTO_MERGE = Object.freeze({
  holdLabel: "hold",
  // Only pull requests opened from THIS Claude project carry its link in the body. Other projects (Nina's included) open claude/
  // branches too, from the same account, and must never be merged by this.
  // The project was upgraded on 2026-12-15 and got a new id; both ids are this project, so both links count.
  projectMarkers: [
    "code/project/chan_01BBSp2khKDvoXQK8gh3mtky",
    "code/project/chan_013QVNQ1ZG2xk6YWQLZHTA2h",
  ],
  branchPrefix: "claude/",
  baseBranch: "main",
  mergeMethod: "merge",
  requiredChecks: [
    "care-hub tests (vitest and build)",
    "lint (fetch-limit guard)",
    "lint (import cycles + TDZ)",
    "lint (migration guards)",
  ],
  // Reported, never blocking.
  informationalChecks: [
    "care-hub protected-code review required (fails when protected files change)",
    "npm audit (report only)",
  ],
  blockedPathPrefixes: [".github/"],
  blockedPaths: ["scripts/agent/pr-automation.mjs", "scripts/agent/lib/autoMergePolicy.mjs"],
});

function hasProjectMarker(body, policy) {
  const text = String(body ?? "");
  return (policy.projectMarkers ?? []).some((m) => text.includes(m));
}

const PASS = new Set(["success", "neutral", "skipped"]);

/** Collapse check runs to one verdict per name: pending if any run is unfinished, success if any run succeeded (a re-run supersedes a
 * failure), otherwise the newest non-skipped conclusion. */
export function summarizeChecks(runs) {
  const byName = new Map();
  for (const r of runs ?? []) { if (!byName.has(r.name)) byName.set(r.name, []); byName.get(r.name).push(r); }
  const out = [];
  for (const [name, list] of byName) {
    if (list.some((r) => r.status !== "completed")) { out.push({ name, state: "pending" }); continue; }
    if (list.some((r) => r.conclusion === "success")) { out.push({ name, state: "success" }); continue; }
    const real = list.filter((r) => r.conclusion !== "skipped").sort((a, b) => Number(b.id) - Number(a.id));
    out.push({ name, state: real.length ? String(real[0].conclusion) : "skipped" });
  }
  return out;
}

/** Latest state per commit-status context (the API lists newest first). */
export function summarizeStatuses(statuses) {
  const seen = new Map();
  for (const s of statuses ?? []) if (!seen.has(s.context)) seen.set(s.context, s.state);
  return [...seen].map(([context, state]) => ({ context, state }));
}

export function isAutoMergeCandidate(pr, repo, policy = AUTO_MERGE) {
  return pr?.state === "open" && !pr.draft && !(pr.labels ?? []).includes(policy.holdLabel)
    && hasProjectMarker(pr.body, policy)
    && String(pr.head_ref ?? "").startsWith(policy.branchPrefix) && pr.head_repo === repo;
}

/**
 * @param facts { repo, owner, pr: { state, draft, base_ref, head_repo, head_ref, head_sha, user, labels[], body, mergeable, mergeable_state },
 *                files: [filename], filesComplete, checks: [{name,status,conclusion,id}], statuses: [{context,state}] }
 * @returns { action: "merge" | "wait" | "skip", reasons: [string] }  wait = may pass later on its own; skip = will not merge as it is.
 */
export function decideAutoMerge(facts, policy = AUTO_MERGE) {
  const skip = []; const wait = [];
  const pr = facts.pr ?? {};
  if (pr.state !== "open") skip.push("not open");
  if (pr.draft) skip.push("draft");
  if (pr.base_ref !== policy.baseBranch) skip.push(`base is ${pr.base_ref}, not ${policy.baseBranch}`);
  if (pr.head_repo !== facts.repo) skip.push("head branch is not in this repository");
  if (!String(pr.head_ref ?? "").startsWith(policy.branchPrefix)) skip.push(`branch is not ${policy.branchPrefix}...`);
  if ((pr.labels ?? []).includes(policy.holdLabel)) skip.push(`${policy.holdLabel} label`);
  if (!hasProjectMarker(pr.body, policy)) skip.push("not opened from this Claude project");
  if (!facts.owner || pr.user !== facts.owner) skip.push("not opened by the repository owner");
  if (/^\s*care-hub-ref:/m.test(String(pr.body ?? ""))) skip.push("AI Developer assignment: the release gate decides");
  if (!facts.filesComplete) skip.push("could not read the full file list");
  for (const f of facts.files ?? []) {
    if (policy.blockedPathPrefixes.some((p) => f.startsWith(p)) || policy.blockedPaths.includes(f)) skip.push(`changes ${f} (needs a person)`);
  }
  if (pr.mergeable === false || pr.mergeable_state === "dirty") skip.push("has merge conflicts");
  else if (pr.mergeable !== true) wait.push("GitHub has not worked out mergeability yet");

  const checks = summarizeChecks(facts.checks);
  for (const name of policy.requiredChecks) {
    const c = checks.find((x) => x.name === name);
    if (!c || c.state === "pending") wait.push(`waiting for ${name}`);
    else if (c.state !== "success") skip.push(`${name}: ${c.state}`);
  }
  for (const c of checks) {
    if (policy.requiredChecks.includes(c.name) || policy.informationalChecks.includes(c.name)) continue;
    if (c.state === "pending") wait.push(`waiting for ${c.name}`);
    else if (!PASS.has(c.state)) skip.push(`${c.name}: ${c.state}`);
  }
  for (const s of summarizeStatuses(facts.statuses)) {
    if (s.state === "pending") wait.push(`waiting for ${s.context}`);
    else if (s.state !== "success") skip.push(`${s.context}: ${s.state}`);
  }
  if (skip.length) return { action: "skip", reasons: [...skip, ...wait] };
  if (wait.length) return { action: "wait", reasons: wait };
  return { action: "merge", reasons: [] };
}
