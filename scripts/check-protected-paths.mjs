#!/usr/bin/env node
// Protected-path gate. Fails (exit 1) when a pull request changes a protected path
// (docs/agent/protected-paths.json) without authorization bound to its CURRENT head commit.
//
// Two modes:
//   CI (pull_request_target):   node scripts/check-protected-paths.mjs --ci
//       Reads GITHUB_REPOSITORY, PR_NUMBER, HEAD_SHA, GH_TOKEN. Runs from a checkout of the
//       BASE branch, so a PR cannot edit this script or the rules to pass its own check. It
//       only calls the GitHub API; it never executes pull-request code.
//   Local (agent self-check):   node scripts/check-protected-paths.mjs [--base origin/main]
//       Diffs the working tree against the base and reports the tier you would need.
//       Exit 0 = nothing protected; exit 1 = protected paths touched (needs approval).
//
// Policy and limits: docs/agent/AUTONOMOUS_WORKFLOW.md.
import { readFileSync, appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { evaluateChange, evaluateAuthorization } from "./lib/protectedPaths.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const rules = JSON.parse(readFileSync(join(ROOT, "docs/agent/protected-paths.json"), "utf8"));
const args = process.argv.slice(2);
const ci = args.includes("--ci");

function gh(path) {
  const out = execFileSync("gh", ["api", "--paginate", "--slurp", path], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return JSON.parse(out).flat();
}

function summary(lines) {
  const text = lines.join("\n") + "\n";
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

function describe(result) {
  const lines = [];
  const byFile = new Map();
  for (const f of result.findings) {
    const k = `${f.file} [tier ${f.tier}, ${f.ruleId}]`;
    byFile.set(k, [...(byFile.get(k) || []), f.why]);
  }
  for (const [k, whys] of byFile) lines.push(`- \`${k}\` — ${[...new Set(whys)].join("; ")}`);
  return lines;
}

if (ci) {
  const repo = process.env.GITHUB_REPOSITORY;
  const pr = process.env.PR_NUMBER;
  const eventSha = (process.env.HEAD_SHA || "").toLowerCase();
  if (!repo || !pr || !eventSha) {
    console.error("CI mode needs GITHUB_REPOSITORY, PR_NUMBER and HEAD_SHA.");
    process.exit(2);
  }
  const prInfo = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/pulls/${pr}`], { encoding: "utf8" }));
  const liveSha = String(prInfo.head.sha).toLowerCase();
  if (liveSha !== eventSha) {
    summary([`## Protected-path check: stale run`, `This run was for ${eventSha} but the PR head is now ${liveSha}. A newer run exists; ignore this one.`]);
    process.exit(1);
  }
  const files = gh(`repos/${repo}/pulls/${pr}/files?per_page=100`);
  const result = evaluateChange(rules, files);
  if (result.requiredTier === 0) {
    summary([`## Protected-path check: passed`, `No protected path touched (${files.length} files).`]);
    process.exit(0);
  }
  const comments = gh(`repos/${repo}/issues/${pr}/comments?per_page=100`);
  const reviews = gh(`repos/${repo}/pulls/${pr}/reviews?per_page=100`);
  const auth = evaluateAuthorization({ rules, requiredTier: result.requiredTier, headSha: liveSha, comments, reviews });
  const lines = [`## Protected-path check: ${auth.ok && result.needsAlsoChanged.length === 0 ? "authorized" : "BLOCKED"}`, `Highest tier touched: **${result.requiredTier}** (${rules.tiers[result.requiredTier].name}).`, "", ...describe(result), ""];
  if (result.needsAlsoChanged.length) {
    lines.push("**Missing required companion change:**");
    for (const n of result.needsAlsoChanged) lines.push(`- \`${n.file}\` must also change in this PR (rule \`${n.ruleId}\`: BILLING_GUARDRAIL.md requires a Modification log entry).`);
    lines.push("");
  }
  if (auth.ok) {
    lines.push(`Authorization: ${auth.via}, bound to ${liveSha}.`);
  } else {
    lines.push(`Authorization: **${auth.via}**.`, "", `To authorize, an authorizer (${rules.authorizers.join(", ")}) comments on this PR, then re-runs this job:`, "```", `/authorize-protected tier${result.requiredTier} ${liveSha}`, ...(result.requiredTier === 3 ? ["Yes, I authorize modification to <function> for <reason>."] : []), "```", "A new push changes the head commit and invalidates the authorization.");
  }
  summary(lines);
  process.exit(auth.ok && result.needsAlsoChanged.length === 0 ? 0 : 1);
}

// Local mode
const baseIdx = args.indexOf("--base");
const base = baseIdx >= 0 ? args[baseIdx + 1] : "origin/main";
const git = (a) => execFileSync("git", a, { encoding: "utf8", cwd: ROOT, maxBuffer: 256 * 1024 * 1024 });
const mergeBase = git(["merge-base", base, "HEAD"]).trim();
const nameStatus = git(["diff", "--name-status", "-M", mergeBase]).trim().split("\n").filter(Boolean);
const untracked = git(["ls-files", "--others", "--exclude-standard"]).trim().split("\n").filter(Boolean);
const files = [];
for (const line of nameStatus) {
  const [st, a, b] = line.split("\t");
  const filename = b || a;
  let patch = null;
  try {
    patch = st.startsWith("D") ? "" : git(["diff", mergeBase, "--", filename]);
  } catch { /* leave null: fail closed */ }
  files.push({ filename, previous_filename: b ? a : undefined, status: st.startsWith("D") ? "removed" : "modified", patch });
}
for (const u of untracked) files.push({ filename: u, status: "added", patch: readFileSync(join(ROOT, u), "utf8").split("\n").map((l) => "+" + l).join("\n") });
const result = evaluateChange(rules, files);
if (result.requiredTier === 0) {
  console.log(`No protected path touched (${files.length} changed files vs ${base}).`);
  process.exit(0);
}
console.log(`Protected paths touched. Highest tier: ${result.requiredTier} (${rules.tiers[result.requiredTier].name}).\n${describe(result).join("\n")}`);
for (const n of result.needsAlsoChanged) console.log(`Also required: ${n.file} must change (rule ${n.ruleId}).`);
console.log("\nStop and present these changes and their risks to the owner before continuing.");
process.exit(1);
