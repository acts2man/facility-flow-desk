#!/usr/bin/env node
// Protected-path CLASSIFIER. It answers one question: "what is the highest tier this change touches?"
// It does NOT decide who may approve. Approval is GitHub-native and outside the agent:
//   tier >= 2: an approving review from a code owner on the latest push (CODEOWNERS + ruleset)
//   tier == 3: additionally the 'tier3-billing' Environment (required reviewer) in protected-paths.yml
// Comments, labels and PR text authorize nothing, so a shared or forged identity cannot widen access.
//
// Two modes:
//   CI (pull_request_target):   node scripts/check-protected-paths.mjs --ci
//       Env: GITHUB_REPOSITORY, PR_NUMBER, HEAD_SHA, BASE_SHA, GH_TOKEN (read-only), GITHUB_OUTPUT.
//       Runs from a checkout of the BASE branch (a PR cannot edit this script or the rules). The PR head
//       commit is fetched as DATA only and diffed with git (no 3,000-file cap, NUL-safe names). Exit 0 =
//       classified (tier written to $GITHUB_OUTPUT); exit 2 = could not classify -> the check FAILS CLOSED.
//   Local (agent self-check):   node scripts/check-protected-paths.mjs [--base origin/main]
//       Advisory: reports the tier your working tree would need. Exit 0 = nothing protected, 1 = protected.
//
// Policy and limits: docs/agent/AUTONOMOUS_WORKFLOW.md, phase0-hardening-proposal/PLAN.md.
import { readFileSync, appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { evaluateChange, matchesGlob } from "./lib/protectedPaths.mjs";
import { git, changedFiles, assertComplete, addedPatch, parseRawZ } from "./lib/changeSet.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const rules = JSON.parse(readFileSync(join(ROOT, "docs/agent/protected-paths.json"), "utf8"));
const args = process.argv.slice(2);
const ci = args.includes("--ci");

/** Paths a content rule can apply to: only these need their blobs read. */
const contentGlobs = rules.rules.flatMap((r) => [...(r.contentPatterns || []), ...(r.contentTokens || [])].flatMap((c) => c.appliesTo));
const needsPatch = (p) => contentGlobs.some((g) => matchesGlob(g, p));

function summary(lines) {
  const text = lines.join("\n") + "\n";
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

/** Markdown/workflow-command safe rendering of a path (never raw: names can contain newlines or `::`). */
const show = (s) => "`" + JSON.stringify(String(s)).slice(1, -1).replace(/`/g, "'") + "`";

function describe(result) {
  const byFile = new Map();
  for (const f of result.findings) {
    const k = `${show(f.file)} [tier ${f.tier}, ${f.ruleId}]`;
    byFile.set(k, [...(byFile.get(k) || []), f.why]);
  }
  return [...byFile].map(([k, whys]) => `- ${k} — ${[...new Set(whys)].join("; ").replace(/[\r\n]+/g, " ")}`);
}

function setOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

function failClosed(msg) {
  summary([`## Protected-path check: COULD NOT CLASSIFY (blocked)`, msg.replace(/[\r\n]+/g, " "), "", "This check fails closed: an unclassified change is never waved through."]);
  setOutput("tier", "unknown");
  process.exit(2);
}

function runCi() {
  try {
    const repo = process.env.GITHUB_REPOSITORY;
    const pr = process.env.PR_NUMBER;
    const eventHead = (process.env.HEAD_SHA || "").toLowerCase();
    const base = (process.env.BASE_SHA || "").toLowerCase();
    if (!repo || !/^\d+$/.test(pr || "") || !/^[0-9a-f]{40}$/.test(eventHead) || !/^[0-9a-f]{40}$/.test(base)) return failClosed("CI mode needs GITHUB_REPOSITORY, PR_NUMBER, HEAD_SHA and BASE_SHA (40-hex).");

    // Stale-run protection: the PR head may have moved since this event fired.
    const prInfo = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/pulls/${pr}`], { encoding: "utf8" }));
    const liveHead = String(prInfo.head.sha).toLowerCase();
    if (liveHead !== eventHead) return failClosed(`stale run: event head ${eventHead}, PR head is now ${liveHead}. A newer run exists.`);

    // Fetch the PR head as DATA (no checkout). The base commit is already in the checkout (fetch-depth: 0).
    git(["fetch", "--no-tags", "--quiet", "origin", `+refs/pull/${pr}/head:refs/remotes/pr/head`], { cwd: ROOT });
    const fetched = git(["rev-parse", "refs/remotes/pr/head"], { cwd: ROOT }).toString("utf8").trim().toLowerCase();
    if (fetched !== eventHead) return failClosed(`fetched head ${fetched} does not match the event head ${eventHead}.`);

    const { files } = changedFiles({ cwd: ROOT, base, head: fetched, needsPatch });
    assertComplete(files, prInfo.changed_files);
    const result = evaluateChange(rules, files);
    const tier = result.requiredTier;
    const needsOk = result.needsAlsoChanged.length === 0;

    const lines = [`## Protected-path classification: tier ${tier}${tier ? ` (${rules.tiers[tier].name})` : ""}`, `Changed files examined: ${files.length} (git diff, no GitHub listing cap).`, ""];
    if (tier === 0) lines.push("No protected path touched. Ordinary review still applies (every PR needs the code owner's approval).");
    else {
      lines.push(...describe(result), "");
      for (const n of result.needsAlsoChanged) lines.push(`**Missing required companion change:** ${show(n.file)} must also change (rule \`${n.ruleId}\`).`);
      lines.push(tier === 3 ? "**Tier 3:** the `tier3-billing` environment approval is required in addition to the code owner's review." : "**Tier 2:** the code owner's approving review of the latest push is required.");
    }
    summary(lines);
    setOutput("tier", String(tier));
    setOutput("companion_ok", needsOk ? "true" : "false");
    process.exit(0);
  } catch (e) {
    failClosed(`${e && e.message ? e.message : e}`);
  }
}
if (ci) runCi();

// ── Local mode (advisory) ──
const baseIdx = args.indexOf("--base");
const base = baseIdx >= 0 ? args[baseIdx + 1] : "origin/main";
const mergeBase = git(["merge-base", base, "HEAD"], { cwd: ROOT }).toString("utf8").trim();
const files = parseRawZ(git(["diff", "--raw", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--full-index", mergeBase], { cwd: ROOT }));
for (const f of files) if (f.status !== "removed" && needsPatch(f.filename)) f.patch = addedPatch({ cwd: ROOT, from: mergeBase, to: "HEAD", path: f.filename }) ?? null;
const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"], { cwd: ROOT }).toString("utf8").split("\0").filter(Boolean);
for (const u of untracked) files.push({ filename: u, status: "added", mode: "100644", old_mode: "000000", patch: needsPatch(u) ? readFileSync(join(ROOT, u), "utf8").split("\n").map((l) => "+" + l).join("\n") : "" });
const result = evaluateChange(rules, files);
if (result.requiredTier === 0) {
  console.log(`No protected path touched (${files.length} changed files vs ${base}).`);
  process.exit(0);
}
console.log(`Protected paths touched. Highest tier: ${result.requiredTier} (${rules.tiers[result.requiredTier].name}).\n${describe(result).join("\n")}`);
for (const n of result.needsAlsoChanged) console.log(`Also required: ${n.file} must change (rule ${n.ruleId}).`);
console.log("\nThis local check is advisory. Stop and present these changes and their risks to the owner before continuing.");
process.exit(1);
