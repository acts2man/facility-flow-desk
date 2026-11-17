import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const REPO_ROOT = path.resolve(__dirname, "../../../..");
export const G = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] }).toString();

/** A throw-away repo with one commit containing `files` ({path: content}). */
export function tempRepo(files = { "src/a.js": "export const a = 1;\n" }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentv1-"));
  G(dir, "init", "-q", "-b", "main");
  for (const [p, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), c); }
  G(dir, "add", "-A"); G(dir, "commit", "-q", "-m", "base");
  return { dir, sha: G(dir, "rev-parse", "HEAD").trim() };
}

export const baseTask = (over = {}) => ({
  schema_version: 1, id: "demo-task", type: "feature", title: "Demo", modifiable_tests: [], required_tests: ["src/lib/__tests__/thing.test.js"], require_investigation: true, goal: "A goal that is long enough to pass.", proven_when: "It works as described.",
  allowed_paths: ["src/components/x/Thing.jsx", "src/lib/thing.js", "src/lib/__tests__/thing.test.js"],
  forbidden_paths: [], forbidden_added_patterns: [], test_commands: ["npx vitest run"], verify_commands: ["npm run build"],
  max_files: 6, max_added_lines: 600, max_repair_cycles: 3, timeout_minutes: 30, max_budget_usd: 5, ...over,
});
