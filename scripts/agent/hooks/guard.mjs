#!/usr/bin/env node
// PreToolUse guard for the dedicated CRM engineering agent (Claude Code scheduled task). Defence in depth, NOT the security boundary:
// the boundaries are the credential-free environment, the CI protected-path job and the human pull-request review.
//
// Active only when the task's environment sets CARE_HUB_AGENT=1, so it never gets in the way of an ordinary interactive session.
// Registered in .claude/settings.json; both this file and .claude/** are protected paths, so the agent cannot edit its own guard.
//
// Rules (any violation exits 2 with a reason, which Claude Code feeds back to the agent):
//   * file writes: only inside the project (or the temp dir), never in .git, never a path infra/agent/lib/policy.mjs protects,
//     and never before the agent is on a claude/ branch (an investigation never changes files)
//   * scope: a push is refused when the branch differs from main by more than 15 files
//   * git: push only `origin HEAD|claude/...` from a claude/ branch, no force / delete / refspec tricks, no --no-verify, no merge / rebase / config / remote;
//     commit and push are refused while any changed file is protected
//   * gh: issue comment / label edit / issue view / pr create --draft / pr view / pr list only; never merge, ready, review, close, api writes, secrets, workflows
//   * no curl / wget / ssh, no database clients, no reading .env / credentials, no dependency changes
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { protectedReason, unusualPathReason } from "../../../infra/agent/lib/policy.mjs";

import { reviewedDraftPath, reviewedDraftScope } from "../lib/reviewedDraft.mjs";
import { checkChange } from "../pr-policy-check.mjs";

const deny = (reason) => ({ allow: false, reason: `care-hub guard: ${reason}` });
const ok = { allow: true };
const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export function decideWrite({ filePath, projectDir, branch }) {
  if (!filePath) return deny("no file path given");
  const abs = path.resolve(projectDir, filePath);
  const rel = path.relative(projectDir, abs).split(path.sep).join("/");
  const insideProject = !(rel.startsWith("..") || path.isAbsolute(rel));
  const tmp = path.resolve(os.tmpdir());
  // scratch files outside the repository are fine; anything inside the repository (even if the checkout itself lives under /tmp) gets the full rules
  if (!insideProject) return abs === tmp || abs.startsWith(tmp + path.sep) || abs.startsWith("/tmp/") ? ok : deny(`${filePath} is outside the repository`);
  const odd = unusualPathReason(rel);
  if (odd) return deny(`${rel}: ${odd}`);
  const prot = protectedReason(rel);
  const draftScope = reviewedDraftScope(branch);
  if (draftScope && !reviewedDraftPath(draftScope, rel)) return deny(`${rel} is outside the reviewed draft scope`);
  if (!draftScope && prot) return deny(`${rel} is protected (${prot.why}); a person must make this change`);
  if (!/^claude\/[A-Za-z0-9._\/-]+$/.test(branch || "")) return deny("no file may change before you are on a claude/ branch (investigation mode never edits files)");
  return ok;
}

/** Scope guard for an autonomous run: a pull request touching more files than this is not "the smallest change that does the job". */
export const MAX_FILES = 15;
const PUSH_OK = /^git\s+push(?:\s+(?:-u|--set-upstream))?\s+origin\s+(?:HEAD|claude\/[A-Za-z0-9._\/-]+)\s*$/;
const GH_OK = /^gh\s+(?:issue\s+(?:view|comment|edit|list)|pr\s+(?:view|list|diff|checks|create|comment)|run\s+(?:list|view)|repo\s+view)\b/;

export function decideBash({ command, branch, changedFiles = [], pushedFiles = [] }) {
  const raw = String(command ?? "");
  const draftScope = reviewedDraftScope(branch);
  const outsideScope = (file) => unusualPathReason(file) || (draftScope ? !reviewedDraftPath(draftScope, file) : protectedReason(file));
  // each simple command separately (&&, ||, ;, |, newlines): a safe prefix must not hide an unsafe tail
  const parts = raw.split(/&&|\|\||;|\||\n/).map((s) => s.trim()).filter(Boolean);
  for (const c of parts) {
    const words = c.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, "");
    if (/\b(curl|wget|nc|ncat|ssh|scp|sftp|telnet|ftp)\b/.test(words)) return deny("network tools are not allowed");
    if (/\b(psql|pg_dump|pg_restore|supabase)\b/.test(words)) return deny("no database or Supabase access");
    if (/(^|\s|\/)\.env(\.|\b)|id_rsa|\.git-credentials|\.npmrc|\bprintenv\b|^env$|\/proc\/\S*environ/.test(words)) return deny("reading environment or credential files is not allowed");
    if (/\bnpm\s+(install|i|add|uninstall|publish|login|config|set)\b|\b(yarn|pnpm)\s+(add|install|remove|publish)\b|\bnpx\s+(-y|--yes)\b/.test(words)) return deny("dependency and package changes are not allowed");
    if (/--no-verify|--no-gpg-sign|core\.hooksPath/.test(words)) return deny("do not bypass hooks");
    if (/^git\s+(merge|rebase|cherry-pick|config|remote|filter-branch|update-ref|tag|stash\s+drop)\b/.test(words)) return deny("that git command is not allowed");
    if (/^git\s+reset\s+--hard\s+origin/.test(words)) return deny("do not reset to origin");
    if (/^git\s+push\b/.test(words)) {
      if (/(\s|^)(-f|--force\S*|--delete|--mirror|--all|--tags|-d)\b|\s:\S|\s\+\S/.test(words)) return deny("force / delete / refspec pushes are not allowed");
      if (draftScope && !/\borigin\s+HEAD\s*$/.test(words)) return deny("push only the current reviewed draft branch");
      if (!PUSH_OK.test(words)) return deny("push only `git push [-u] origin HEAD` or `origin claude/<name>`");
      if (!/^claude\//.test(branch || "")) return deny("you are not on a claude/ branch");
      const bad = pushedFiles.find(outsideScope);
      if (bad) return deny(`the branch changes protected file ${bad}; a person must make that change`);
      if (new Set(pushedFiles).size > MAX_FILES) return deny(`the branch changes more than ${MAX_FILES} files: that is beyond the assignment's scope; report it as a blocker instead`);
    }
    if (/^git\s+commit\b/.test(words)) {
      if (!/^claude\//.test(branch || "")) return deny("commit only on a claude/ branch");
      const bad = changedFiles.find(outsideScope);
      if (bad) return deny(`${bad} is protected; revert it before committing`);
    }
    if (/^git\s+checkout\s+(-B|-b)\b/.test(words) && !/^git\s+checkout\s+(-B|-b)\s+claude\/[A-Za-z0-9._\/-]+(\s+\S+)?\s*$/.test(words)) return deny("create only claude/ branches");
    if (/^gh\b/.test(words) && !GH_OK.test(words)) return deny("that gh command is not allowed (comments, labels, issue/pr views and `gh pr create --draft` only)");
    if (/^gh\s+pr\s+create\b/.test(words) && !/--draft\b/.test(words)) return deny("pull requests must be drafts");
    if (/^gh\s+issue\s+edit\b/.test(words) && !/^gh\s+issue\s+edit\s+\d+\s+(?:--add-label\s+\S+\s*)+$/.test(words)) return deny("issue edit may only add labels");
    if (/\bgh\s+(pr\s+(merge|ready|review|close|edit)|api|secret|workflow|auth|release|repo\s+(delete|edit|fork))\b/.test(words)) return deny("that gh command is not allowed");
  }
  return ok;
}

function git(args, cwd) { try { return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean); } catch { return []; } }

export function decide({ tool, input, projectDir, branch, changedFiles, pushedFiles }) {
  if (WRITE_TOOLS.has(tool)) return decideWrite({ filePath: input?.file_path ?? input?.notebook_path, projectDir, branch });
  if (tool === "Bash") return decideBash({ command: input?.command, branch, changedFiles, pushedFiles });
  return ok;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (process.env.CARE_HUB_AGENT !== "1") process.exit(0);          // not the scheduled task: do nothing
  let payload;
  try { payload = JSON.parse(fs.readFileSync(0, "utf8")); } catch { console.error("care-hub guard: unreadable hook input"); process.exit(2); }
  try {
    const projectDir = path.resolve(process.env.CLAUDE_PROJECT_DIR || payload.cwd || process.cwd());
    const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], projectDir)[0] || "";
    const cmd = String(payload.tool_input?.command ?? "");
    const needFiles = payload.tool_name === "Bash" && /\bgit\s+(commit|push)\b/.test(cmd);
    const changedFiles = needFiles ? [...git(["diff", "--name-only", "HEAD"], projectDir), ...git(["diff", "--name-only", "--cached"], projectDir), ...git(["ls-files", "-o", "--exclude-standard"], projectDir)] : [];
    const pushedFiles = needFiles ? [...changedFiles, ...git(["diff", "--name-only", "origin/main...HEAD"], projectDir)] : [];
    const draftScope = reviewedDraftScope(branch);
    if (draftScope && payload.tool_name === "Bash" && /\bgit\s+push\b/.test(cmd)) {
      const { findings } = checkChange({ cwd: projectDir, base: "origin/main", head: "HEAD", draftScope });
      if (findings.length) {
        console.error("care-hub guard: reviewed draft rejected:", findings[0].path, findings[0].why);
        process.exit(2);
      }
    }
    const d = decide({ tool: payload.tool_name, input: payload.tool_input, projectDir, branch, changedFiles, pushedFiles });
    if (!d.allow) { console.error(d.reason); process.exit(2); }
  } catch (e) { console.error("care-hub guard: could not evaluate (" + String(e?.message ?? e).slice(0, 100) + "); refusing"); process.exit(2); }
}
