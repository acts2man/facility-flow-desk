#!/usr/bin/env node
// SessionStart hook. Two jobs:
//   1. Make sure dependencies exist for cloud sessions WITHOUT reinstalling on every start:
//      `npm ci` runs only when CLAUDE_CODE_REMOTE=true AND (node_modules is missing OR
//      package-lock.json changed since the last install). Local sessions never install.
//   2. Inject a short brief (additionalContext) pointing at the project knowledge, so agents
//      do not depend on .claude/CLAUDE.md being loaded next to the root CLAUDE.md.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const notes = [];

try {
  const lock = join(root, "package-lock.json");
  const stampFile = join(root, "node_modules/.agent-lock-hash");
  const hash = existsSync(lock) ? createHash("sha1").update(readFileSync(lock)).digest("hex") : "none";
  const have = existsSync(join(root, "node_modules")) && existsSync(stampFile) ? readFileSync(stampFile, "utf8").trim() : null;
  if (process.env.CLAUDE_CODE_REMOTE === "true") {
    if (have === hash) {
      notes.push("Dependencies: node_modules up to date (skipped npm ci).");
    } else {
      execFileSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: root, stdio: ["ignore", "ignore", "inherit"], timeout: 280000 });
      writeFileSync(stampFile, hash);
      notes.push("Dependencies: ran npm ci (node_modules was missing or package-lock.json changed).");
    }
  } else if (!existsSync(join(root, "node_modules"))) {
    notes.push("Dependencies: node_modules is missing. Run `npm ci` once before running tests (not done automatically outside cloud sessions).");
  }
} catch (e) {
  notes.push(`Dependencies: npm ci FAILED (${e.message.split("\n")[0]}). Tests and build will not run until fixed.`);
}

const brief = [
  "Sacramento Care Hub engineering brief (from .claude/hooks/session-start.mjs):",
  "- Project knowledge index: docs/agent/DOMAIN_INDEX.md. Autonomous lifecycle and tiers: docs/agent/AUTONOMOUS_WORKFLOW.md. Operating rules: CLAUDE_OPERATING_RULES.md (tag claims VERIFIED / REPORTED / INFERRED; state 'This is proven when ___' first).",
  "- Protected paths are listed in docs/agent/protected-paths.json. Run `node scripts/check-protected-paths.mjs` before opening a PR. Tier 2/3 files need the owner's approval; BILLING_GUARDRAIL.md exact-form authorization applies to tier 3. If a needed edit is protected, stop and present the proposed change and its risks.",
  "- Never merge, deploy, apply migrations, or write to live Supabase data. Schema reaches production only by a migration file merged to main (CLAUDE.md section 0A). Open DRAFT PRs only. Max 3 repair cycles per failure (`node scripts/agent/repair-ledger.mjs record ...`).",
  "- Entry point for feature work: /feature <plain-English request>.",
  ...notes,
].join("\n");

process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: brief } }));
