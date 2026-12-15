#!/usr/bin/env node
// Pull request automation (trusted; run by .github/workflows/pr-automation.yml from the DEFAULT branch, never from a pull request).
//   node scripts/agent/pr-automation.mjs [--pr N] [--dry-run]
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, REPOSITORY_OWNER.
//
// Two jobs, in this order, for every open pull request (or just --pr N):
//
// 1. PROTECTED-CODE REVIEW. Since 2026-12-02 GitHub blocks `pull_request_target` by default in public repositories, and this repository
//    became public on 2026-12-15 (about 18:07 UTC). From then on every `pull_request_target` run of care-hub-pr.yml ended in
//    startup_failure, so the protected-code review check never ran: the CRM saw no verdict and the release gate, which requires it,
//    could release nothing. This step runs the SAME base-branch script (scripts/agent/pr-policy-check.mjs) against the pull request's
//    commits - fetched and read, never executed - and publishes the result as a check run with the SAME name on the head commit, so
//    every consumer (the CRM, the release gate, a person) sees exactly what it saw before. It is skipped when that commit already has
//    a real (non-skipped) run of the check.
//
// 2. AUTO-MERGE of Claude session pull requests labelled `automerge` (rules: scripts/agent/lib/autoMergePolicy.mjs).
import fs from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { AUTO_MERGE, decideAutoMerge, isAutoMergeCandidate } from "./lib/autoMergePolicy.mjs";

const REVIEW_CHECK = "care-hub protected-code review required (fails when protected files change)";
const API = "https://api.github.com";
const args = process.argv.slice(2);
const val = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const dryRun = args.includes("--dry-run") || process.env.DRY_RUN === "true";
const repo = process.env.GITHUB_REPOSITORY || "acts2man/facility-flow-desk";
const owner = process.env.REPOSITORY_OWNER || repo.split("/")[0];
const token = process.env.GITHUB_TOKEN;
if (repo !== "acts2man/facility-flow-desk") { console.error("wrong repository"); process.exit(2); }
if (!token) { console.error("GITHUB_TOKEN is required"); process.exit(2); }

async function call(method, path, body) {
  const r = await fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json", "user-agent": "care-hub-pr-automation" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { ok: r.ok, status: r.status, json };
}
async function get(path) { const r = await call("GET", path); if (!r.ok) throw new Error(`GitHub GET ${path.split("?")[0]} -> ${r.status}`); return r.json; }
async function paged(path, pick, max = 10) {
  const out = [];
  for (let p = 1; p <= max; p++) { const j = await get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${p}`); const items = pick(j) ?? []; out.push(...items); if (items.length < 100) break; }
  return out;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getPull(n) {
  let j = await get(`/repos/${repo}/pulls/${n}`);
  for (let i = 0; i < 5 && j.mergeable === null && j.state === "open"; i++) { await sleep(3000); j = await get(`/repos/${repo}/pulls/${n}`); }
  return { number: j.number, title: j.title, state: j.state, draft: !!j.draft, base_ref: j.base?.ref, base_sha: j.base?.sha, head_repo: j.head?.repo?.full_name ?? null,
    head_ref: j.head?.ref, head_sha: j.head?.sha, user: j.user?.login, labels: (j.labels ?? []).map((l) => l.name), body: j.body ?? "", mergeable: j.mergeable,
    mergeable_state: j.mergeable_state, changed_files: j.changed_files };
}
const checkRuns = (sha) => paged(`/repos/${repo}/commits/${sha}/check-runs?filter=all`, (j) => (j.check_runs ?? []).map((c) => ({ id: c.id, name: c.name, status: c.status, conclusion: c.conclusion, app: c.app?.slug ?? null })), 5);

// ---- 1. protected-code review -----------------------------------------------------------------------------------------------------
async function ensureReview(pr) {
  const runs = await checkRuns(pr.head_sha);
  if (runs.some((r) => r.name === REVIEW_CHECK && r.app === "github-actions" && !(r.status === "completed" && r.conclusion === "skipped"))) return "already reviewed";
  const ref = `refs/remotes/pr/${pr.number}`;
  execFileSync("git", ["fetch", "--no-tags", "-q", "origin", `+refs/pull/${pr.number}/head:${ref}`]);
  execFileSync("git", ["fetch", "--no-tags", "-q", "origin", pr.base_sha]);
  const r = spawnSync("node", ["scripts/agent/pr-policy-check.mjs", pr.base_sha, ref], { encoding: "utf8" });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.slice(0, 60000);
  const conclusion = r.status === 0 ? "success" : "failure";
  const title = r.status === 0 ? "No protected files changed" : r.status === 1 ? "Protected files changed: a person reviews this" : "The check could not run";
  if (dryRun) return `would publish ${conclusion}`;
  const c = await call("POST", `/repos/${repo}/check-runs`, { name: REVIEW_CHECK, head_sha: pr.head_sha, status: "completed", conclusion,
    output: { title, summary: "```\n" + out + "\n```" } });
  if (!c.ok) throw new Error(`could not publish the review check (${c.status})`);
  return `published ${conclusion}`;
}

// ---- 2. auto-merge ----------------------------------------------------------------------------------------------------------------
async function tryMerge(pr) {
  const events = await paged(`/repos/${repo}/issues/${pr.number}/events`, (j) => j, 5);
  const labeled = events.filter((e) => e.event === "labeled" && e.label?.name === AUTO_MERGE.label);
  const files = await paged(`/repos/${repo}/pulls/${pr.number}/files`, (j) => j.map((f) => f.filename), 30);
  const status = await get(`/repos/${repo}/commits/${pr.head_sha}/status`);
  const facts = { repo, owner, pr, labeledBy: labeled.at(-1)?.actor?.login ?? null, files, filesComplete: files.length === pr.changed_files,
    checks: await checkRuns(pr.head_sha), statuses: (status.statuses ?? []).map((s) => ({ context: s.context, state: s.state })) };
  const d = decideAutoMerge(facts);
  if (d.action !== "merge") return `${d.action}: ${d.reasons.join("; ")}`;
  if (dryRun) return "would merge";
  const m = await call("PUT", `/repos/${repo}/pulls/${pr.number}/merge`, { merge_method: AUTO_MERGE.mergeMethod, sha: pr.head_sha,
    commit_title: `Merge pull request #${pr.number} from ${pr.head_repo.split("/")[0]}/${pr.head_ref}`,
    commit_message: `${pr.title}\n\nMerged automatically: labelled ${AUTO_MERGE.label}, every check green.` });
  if (!m.ok) return `merge refused (${m.status}): ${String(m.json?.message ?? "").slice(0, 160)}`;
  return `MERGED ${m.json?.sha ?? ""}`;
}

const one = val("--pr") || process.env.INPUT_PR;
const numbers = one ? [Number(one)] : (await paged(`/repos/${repo}/pulls?state=open&sort=created&direction=asc`, (j) => j.map((p) => p.number), 5));
if (numbers.some((n) => !Number.isInteger(n) || n < 1)) { console.error("bad pull request number"); process.exit(2); }
const lines = []; let failed = false;
for (const n of numbers) {
  try {
    const pr = await getPull(n);
    if (pr.state !== "open") { lines.push(`- #${n}: not open`); continue; }
    const review = await ensureReview(pr);
    let merge = "not a candidate";
    if (isAutoMergeCandidate(pr, repo)) merge = await tryMerge(pr);
    lines.push(`- #${n}: review ${review}; auto-merge ${merge}`);
  } catch (e) { failed = true; lines.push(`- #${n}: ERROR ${String(e?.message ?? e).slice(0, 200)}`); }
}
const summary = `### PR automation${dryRun ? " (dry run)" : ""}\n\n${lines.join("\n") || "- nothing open"}\n`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary); } catch { /* optional */ } }
process.exit(failed ? 1 : 0);
