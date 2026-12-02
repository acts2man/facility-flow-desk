import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { decideBash, decideWrite } from "../hooks/guard.mjs";
import { classifyChange } from "../lib/releasePolicy.mjs";
import { checkChange } from "../pr-policy-check.mjs";

const branch = "claude/reviewed-draft/discharge-comment/example";
const draftScope = "discharge-comment";
const banner = "src/components/residents/DischargedResidentBanner.jsx";
const bannerTest = "src/components/residents/__tests__/DischargedResidentBanner.test.jsx";
const existing = "supabase/migrations/20261125195615_edit_resident_discharge_comment.sql";
const migration = "supabase/migrations/20261125221500_add_discharge_comment_validation.sql";

test("scoped draft accepts discharge files and refuses access, billing, and its own policy", () => {
  const projectDir = process.cwd();
  const allowed = (filePath, draftBranch = branch) => decideWrite({ filePath, projectDir, branch: draftBranch }).allow;
  assert.equal(allowed(banner), true);
  assert.equal(allowed(migration), true);
  assert.equal(allowed(bannerTest), true);
  assert.equal(allowed(bannerTest, "claude/ordinary"), true);
  assert.equal(allowed("supabase/tests/discharge_comment/02_behavior.sql"), true);
  assert.equal(allowed(banner, "claude/ordinary"), true);
  assert.equal(allowed("src/lib/permissions.js"), false);
  assert.equal(allowed("src/pages/Payments.jsx"), false);
  assert.equal(allowed(".github/workflows/care-hub-pr.yml"), false);
  assert.equal(allowed("supabase/migrations/20261125221500_automatic_invoice.sql"), false);
  assert.equal(decideBash({ branch, command: "git push -u origin HEAD", pushedFiles: [banner, migration] }).allow, true);
  assert.equal(decideBash({ branch, command: "git push origin claude/other", pushedFiles: [banner] }).allow, false);
  assert.equal(decideBash({ branch, command: "gh pr create" }).allow, false);
  assert.equal(decideBash({ branch, command: "gh pr merge" }).allow, false);
});

test("the real diff admits a new scoped migration for a draft and requests review for release", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "reviewed-draft-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" }).trim();
  const write = (file, content) => {
    const full = path.join(cwd, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  git("init", "-b", "main");
  git("config", "user.email", "tests@example.invalid");
  git("config", "user.name", "Reviewed draft test");
  write(existing, "select 1;\n");
  write(banner, "export const text = 'old';\n");
  git("add", ".");
  git("commit", "-m", "base");
  git("checkout", "-b", branch);
  write(banner, "export const text = 'edited';\n");
  write(migration, "select 1;\n");
  git("add", ".");
  git("commit", "-m", "scoped change");
  const diff = { cwd, base: "main", head: "HEAD" };
  assert.deepEqual(checkChange({ ...diff, draftScope }).findings, []);
  // A migration is OPEN tier since 2026-12-02 (owner decision: adding a feature
  // normally needs schema, so a migration is not a reason to stop or to ask).
  // So it is neither a protected finding NOR review work - the agent simply
  // writes it. What still holds it is the release gate below, and the fact that
  // schema only reaches production when a person merges.
  assert.deepEqual(checkChange(diff).findings, []);
  assert.deepEqual(checkChange(diff).review.map(({ path }) => path).sort(), []);
  const result = classifyChange([{ filename: banner, status: "modified" }, { filename: migration, status: "added" }], { frontend: { allowlist: [banner] } });
  assert.equal(result.category, null);
  const testOnly = classifyChange([{ filename: bannerTest, status: "added", patch: "+test(\"edit\", () => expect(true).toBe(true));" }], {});
  assert.equal(testOnly.category, "test_only");
  assert.deepEqual(result.blockers.map(({ code }) => code), ["PATCH_MISSING", "HUMAN_MERGE_REQUIRED"]);

  write(existing, "select 2;\n");
  write("supabase/migrations/20261125221501_another_discharge_comment.sql", "select 1;\n");
  write(".github/workflows/change.yml", "name: forbidden\n");
  git("add", ".");
  git("commit", "-m", "outside supported scope");
  const findings = checkChange({ ...diff, draftScope }).findings;
  assert.ok(findings.some(({ path, rule }) => path === existing && rule === "migration-history"));
  assert.ok(findings.some(({ path, rule }) => path === ".github/workflows/change.yml" && rule === "draft-scope"));
  assert.ok(findings.some(({ why }) => why.includes("at most one migration")));
});
