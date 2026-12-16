#!/usr/bin/env node
// Protected-code check for pull requests opened by the Claude Code scheduled task (docs/agent/CLAUDE_CODE_SCHEDULED_TASK.md).
//   node scripts/agent/pr-policy-check.mjs <base-ref> <head-ref>
// Applies the SAME path policy the AI Developer harness uses (infra/agent/lib/policy.mjs: protectedReason, unusualPathReason and the
// structural rules) to every file the pull request changes relative to the merge base. Exit 0 = nothing protected; exit 1 = a person must
// review (the GitHub job that runs this is named so the CRM can show "Requires protected-code review"). It reads git only; it executes nothing
// from the pull request.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { changedFiles } from "../../infra/agent/lib/changeSet.mjs";
import { protectedReason, reviewReason, unusualPathReason } from "../../infra/agent/lib/policy.mjs";
import { reviewedDraftFindings, reviewedDraftPath, reviewedDraftScope } from "./lib/reviewedDraft.mjs";
import { gitSafeEnv } from "../../infra/agent/lib/gitEnv.mjs";

/** @returns { files, findings: [{ path, rule, why }] } */
export function checkChange({ cwd, base, head, draftScope = null }) {
  const mb = execFileSync("git", ["merge-base", base, head], { cwd, env: gitSafeEnv(), encoding: "utf8" }).trim();
  const files = changedFiles({ cwd, base: mb, head });
  const findings = draftScope ? reviewedDraftFindings(draftScope, files) : [];
  const review = [];
  for (const f of files) {
    const odd = unusualPathReason(f.filename); if (odd) { findings.push({ path: f.filename, rule: "unusual-path", why: odd }); continue; }
    const prot = protectedReason(f.filename); if (prot && !reviewedDraftPath(draftScope, f.filename)) findings.push({ path: f.filename, rule: prot.rule, why: prot.why });
    // Review tier: the agent is ALLOWED to change these, so this is not a
    // violation - it is the signal that this pull request needs a person to
    // merge it rather than the release gate.
    else if (!prot) { const rev = reviewReason(f.filename); if (rev) review.push({ path: f.filename, rule: rev.rule, why: rev.why }); }
    if (f.mode === "120000" || f.old_mode === "120000") findings.push({ path: f.filename, rule: "symlink", why: "symlinks are not allowed" });
    if (f.mode === "160000" || f.old_mode === "160000") findings.push({ path: f.filename, rule: "submodule", why: "submodules are not allowed" });
    if (f.binary) findings.push({ path: f.filename, rule: "binary", why: "binary files are not allowed" });
    if (f.status === "removed") findings.push({ path: f.filename, rule: "deletion", why: "deleting files needs a person" });
    if (f.status === "modified" && f.old_mode && f.mode && f.old_mode !== f.mode) findings.push({ path: f.filename, rule: "mode-change", why: `file mode ${f.old_mode} -> ${f.mode}` });
  }
  return { files, findings, review };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [base, head, option, ...extra] = process.argv.slice(2);
  let draftScope = null;
  if (option === "--reviewed-draft" && extra.length === 0) {
    const branch = execFileSync("git", ["branch", "--show-current"], { env: gitSafeEnv(), encoding: "utf8" }).trim();
    draftScope = reviewedDraftScope(branch);
    if (!draftScope || head !== "HEAD") {
      console.error("Reviewed draft check requires HEAD on a scoped claude/reviewed-draft branch");
      process.exit(64);
    }
  } else if (option !== undefined) {
    console.error("usage: pr-policy-check.mjs <base-ref> <head-ref> [--reviewed-draft]");
    process.exit(64);
  }
  if (!base || !head || !/^[A-Za-z0-9_./~^@{}-]+$/.test(base) || !/^[A-Za-z0-9_./~^@{}-]+$/.test(head)) { console.error("usage: pr-policy-check.mjs <base-ref> <head-ref>"); process.exit(64); }
  const { files, findings, review } = checkChange({ cwd: process.cwd(), base, head, draftScope });
  const lines = [`care-hub PR policy: ${files.length} file(s) changed`,
    ...findings.map((f) => `PROTECTED ${f.path} (${f.rule}: ${f.why})`),
    ...review.map((f) => `HUMAN MERGE ${f.path} (${f.rule}: ${f.why})`),
    `protected-files: ${new Set(findings.map((f) => f.path)).size}`,
    `human-merge-files: ${new Set(review.map((f) => f.path)).size}`];
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "### care-hub protected-code review\n\n```\n" + lines.join("\n") + "\n```\n"); } catch { /* summary is optional */ } }
  process.exit(findings.length ? 1 : 0);
}
