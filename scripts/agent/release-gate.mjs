#!/usr/bin/env node
// The automatic release gate (trusted; run by .github/workflows/care-hub-release-gate.yml from the default branch).
//   node scripts/agent/release-gate.mjs [--pr N] [--dry-run] [--assume-authorized]
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, CARE_HUB_RELEASE_URL, CARE_HUB_RELEASE_SECRET.
// --dry-run decides and prints, changes nothing and tells the CRM nothing. --assume-authorized (dry run only) replaces the CRM's answer so a pull request that
// predates the feature can still be shown against the file/check rules.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGithubClient, createCrmClient } from "./lib/releaseGithub.mjs";
import { attemptRelease } from "./lib/releaseGateRun.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const policy = JSON.parse(fs.readFileSync(path.join(here, "release-policy.json"), "utf8"));
const args = process.argv.slice(2);
const flag = (n) => args.includes(n); const val = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const dryRun = flag("--dry-run") || process.env.DRY_RUN === "true"; const assume = flag("--assume-authorized") || process.env.ASSUME_AUTHORIZED === "true";
const repo = process.env.GITHUB_REPOSITORY || "acts2man/facility-flow-desk";
if (repo !== "acts2man/facility-flow-desk") { console.error("wrong repository"); process.exit(2); }
if (!process.env.GITHUB_TOKEN) { console.error("GITHUB_TOKEN is required"); process.exit(2); }
if (!dryRun && (!process.env.CARE_HUB_RELEASE_URL || !process.env.CARE_HUB_RELEASE_SECRET)) { console.error("the CRM release URL and secret are required (fail closed)"); process.exit(2); }
if (assume && !dryRun) { console.error("--assume-authorized is only allowed with --dry-run"); process.exit(2); }

const github = createGithubClient({ token: process.env.GITHUB_TOKEN, repo });
const crm = process.env.CARE_HUB_RELEASE_URL && process.env.CARE_HUB_RELEASE_SECRET ? createCrmClient({ url: process.env.CARE_HUB_RELEASE_URL, secret: process.env.CARE_HUB_RELEASE_SECRET }) : { check: async () => ({ authorized: false, reason: "dry run without CRM" }), authorize: async () => ({ authorized: false }), record: async () => ({}) };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(m);

const one = val("--pr") || process.env.INPUT_PR;
const numbers = one ? [Number(one)] : await github.listOpenClaudePulls(policy.branchPrefix);
if (numbers.some((n) => !Number.isInteger(n) || n < 1)) { console.error("bad pull request number"); process.exit(2); }
const results = []; let failed = false;
for (const number of numbers) {
  try {
    const r = await attemptRelease({ github, crm, policy, number, dryRun, assumeAuthorized: assume, fetchImpl: fetch, sleep, now: () => Date.now(), log });
    results.push(r);
    if (["merged_deploy_failed", "merged_health_failed", "merged_report_failed", "merge_state_unknown"].includes(r.outcome)) { failed = true; break; }
    if (r.outcome === "released") break;           // one release per run: the next one starts from a clean, verified main
  } catch (e) { results.push({ outcome: "error", number, reason: String(e?.message ?? e).slice(0, 200) }); failed = true; break; }
}
const summary = results.map((r) => `- #${r.number}: **${r.outcome}**${r.reason ? ` - ${r.reason}` : ""}${r.decision?.blockers?.length ? ` - ${r.decision.blockers.map((b) => b.code).join(", ")}` : ""}${r.decision?.category ? ` (${r.decision.category})` : ""}`).join("\n") || "- nothing to do";
console.log(JSON.stringify(results.map((r) => ({ number: r.number, outcome: r.outcome, category: r.decision?.category ?? null, blockers: (r.decision?.blockers ?? []).map((b) => `${b.code}: ${b.detail}`), checks: r.decision?.checks ?? undefined, files: r.files })), null, 2));
if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### care-hub release gate${dryRun ? " (dry run)" : ""}\n\n${summary}\n`); } catch { /* optional */ } }
process.exit(failed ? 1 : 0);
