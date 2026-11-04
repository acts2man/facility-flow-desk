#!/usr/bin/env node
// Claude Code PreToolUse guard. One entrypoint, several modes (argv[2]):
//
//   protect                 every tool call in every session and subagent (settings.json):
//                           blocks writes to protected paths, dangerous shell commands,
//                           and non-read-only SQL sent to the live database over MCP.
//   readonly-bash           Bash for read-only agents (explorer, reviewer, migration analyst).
//                           argv[3..] = extra regexes allowed as whole segments.
//   write-only <globs,...>  Edit/Write only inside the listed globs (test agent, docs agent).
//
// Contract (Claude Code hooks): reads the tool call as JSON on stdin. Exit 2 + stderr = block.
// Exit 0 + JSON on stdout with permissionDecision "ask" = ask the user. Exit 0 with no output =
// no opinion (normal permission flow). Any internal error BLOCKS (fail closed).
//
// Rules: docs/agent/protected-paths.json. Logic + tests: scripts/lib/protectedPaths.mjs.
import { readFileSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import {
  checkWritePath, checkBashCommand, checkReadonlyBash, checkRestrictedWrite, checkReadonlySql,
} from "../../scripts/lib/protectedPaths.mjs";

function out(d) {
  if (d.decision === "deny") {
    process.stderr.write(d.reason + "\n");
    process.exit(2);
  }
  if (d.decision === "ask") {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: d.reason } }));
  }
  process.exit(0);
}

try {
  const mode = process.argv[2];
  const input = JSON.parse(readFileSync(0, "utf8"));
  const projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const rules = JSON.parse(readFileSync(join(projectDir, "docs/agent/protected-paths.json"), "utf8"));
  const auth = process.env.CLAUDE_PROTECTED_AUTH || "";
  const tool = input.tool_name || "";
  const ti = input.tool_input || {};

  const rel = (p) => (isAbsolute(p) ? relative(projectDir, p) : p);
  const filePath = ti.file_path || ti.notebook_path || ti.path;

  if (mode === "protect") {
    if (/^(Edit|Write|NotebookEdit|MultiEdit)$/.test(tool) && filePath) out(checkWritePath(rules, rel(filePath), auth));
    if (tool === "Bash") out(checkBashCommand(rules, ti.command, auth));
    if (/^mcp__Supabase__execute_sql$/.test(tool)) out(checkReadonlySql(rules, ti.query));
    if (/^mcp__github__create_pull_request$/.test(tool) && ti.draft !== true) {
      out({ decision: "deny", reason: "Pull requests opened by agents must be DRAFTS (draft: true). The owner marks them ready and merges." });
    }
    if (/^mcp__github__update_pull_request$/.test(tool) && (ti.draft === false || ti.state === "closed" || ti.base)) {
      out({ decision: "deny", reason: "Agents may not mark a PR ready, close it, or change its base branch." });
    }
    process.exit(0);
  }
  if (mode === "readonly-bash") {
    if (tool === "Bash") out(checkReadonlyBash(ti.command, process.argv.slice(3)));
    process.exit(0);
  }
  if (mode === "write-only") {
    const globs = (process.argv[3] || "").split(",").filter(Boolean);
    if (/^(Edit|Write|NotebookEdit|MultiEdit)$/.test(tool) && filePath) out(checkRestrictedWrite(rules, rel(filePath), globs, auth));
    process.exit(0);
  }
  process.stderr.write(`guard.mjs: unknown mode "${mode}"\n`);
  process.exit(2);
} catch (e) {
  process.stderr.write(`guard.mjs failed closed: ${e && e.message}\n`);
  process.exit(2);
}
