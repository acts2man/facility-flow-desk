#!/usr/bin/env node
// Protected-code check for pull requests opened by the Claude Code scheduled task (docs/agent/CLAUDE_CODE_SCHEDULED_TASK.md).
//   node scripts/agent/pr-policy-check.mjs <base-ref> <head-ref>
// Applies the SAME path policy the AI Developer harness uses (infra/agent/lib/policy.mjs: protectedReason, unusualPathReason and the
// structural rules) to every file the pull request changes relative to the merge base. Exit 0 = no findings or independently reviewed
// maintenance in trusted CI. Exit 1 = protected change. It executes nothing from the pull request.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { changedFiles } from "../../infra/agent/lib/changeSet.mjs";
import { protectedReason, unusualPathReason } from "../../infra/agent/lib/policy.mjs";
import { gitSafeEnv } from "../../infra/agent/lib/gitEnv.mjs";
import { checkGitHubMaintenanceReview } from "./lib/protectedReviewGitHub.mjs";

/** @returns { files, findings: [{ path, rule, why }] } */
export function checkChange({ cwd, base, head }) {
  const mb = execFileSync("git", ["merge-base", base, head], { cwd, env: gitSafeEnv(), encoding: "utf8" }).trim();
  const files = changedFiles({ cwd, base: mb, head });
  const findings = [];
  for (const f of files) {
    const odd = unusualPathReason(f.filename); if (odd) { findings.push({ path: f.filename, rule: "unusual-path", why: odd }); continue; }
    const prot = protectedReason(f.filename); if (prot) findings.push({ path: f.filename, rule: prot.rule, why: prot.why });
    if (f.mode === "120000" || f.old_mode === "120000") findings.push({ path: f.filename, rule: "symlink", why: "symlinks are not allowed" });
    if (f.mode === "160000" || f.old_mode === "160000") findings.push({ path: f.filename, rule: "submodule", why: "submodules are not allowed" });
    if (f.binary) findings.push({ path: f.filename, rule: "binary", why: "binary files are not allowed" });
    if (f.status === "removed") findings.push({ path: f.filename, rule: "deletion", why: "deleting files needs a person" });
    if (f.status === "modified" && f.old_mode && f.mode && f.old_mode !== f.mode) findings.push({ path: f.filename, rule: "mode-change", why: `file mode ${f.old_mode} -> ${f.mode}` });
  }
  return { files, findings };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [base, head] = process.argv.slice(2);
  if (!base || !head || !/^[A-Za-z0-9_./~^@{}-]+$/.test(base) || !/^[A-Za-z0-9_./~^@{}-]+$/.test(head)) { console.error("usage: pr-policy-check.mjs <base-ref> <head-ref>"); process.exit(64); }
  const { files, findings } = checkChange({ cwd: process.cwd(), base, head });
  const headSha = execFileSync("git", ["rev-parse", head], { env: gitSafeEnv(), encoding: "utf8" }).trim();
  const manuallyApproved = await checkGitHubMaintenanceReview({ findings, base, head: headSha });
  const lines = [`care-hub PR policy: ${files.length} file(s) changed`, ...findings.map((f) => `PROTECTED ${f.path} (${f.rule}: ${f.why})`), `protected-files: ${new Set(findings.map((f) => f.path)).size}`];
  if (manuallyApproved) lines.push("Independent maintenance review verified for the current base and head.");
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "### care-hub protected-code review\n\n```\n" + lines.join("\n") + "\n```\n"); } catch { /* summary is optional */ } }
  process.exit(findings.length && !manuallyApproved ? 1 : 0);
}
