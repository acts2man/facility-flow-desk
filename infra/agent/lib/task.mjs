// Structured task format for the autonomous developer (schema_version 1).
//
// A task is a small JSON file written by a human. It is validated in three places: the launcher (before anything starts),
// the agent container (before work starts) and the trusted publisher (which uses its OWN copy of the task file, never the
// one inside the agent's output). Unknown keys are refused so a typo cannot silently widen a task.

import { protectedReason, matchesGlob } from "./policy.mjs";
import { isTestFile } from "./testPolicy.mjs";

export const MAX_REPAIR_CYCLES = 3;
export const DEFAULT_VERIFY_COMMANDS = [
  "npx vitest run",
  "node scripts/lint-fetch-limits.mjs",
  "node scripts/lint-import-cycles.mjs",
  "npm run build",
];

/** Commands the harness will ever run: a fixed set of project scripts, no shell, no operators, no pipes. */
const COMMAND_RE = /^(npx vitest run|npm test|npm run build|node scripts\/lint-[a-z0-9-]+\.mjs)( [A-Za-z0-9_.\/:@=-]+)*$/;
export const isAllowedCommand = (c) => typeof c === "string" && c.length <= 200 && COMMAND_RE.test(c);

const GLOB_RE = /^[A-Za-z0-9_.\-/*?@+]+$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{2,48}$/;
const KEYS = new Set([
  "schema_version", "id", "title", "goal", "proven_when", "allowed_paths", "forbidden_paths", "forbidden_added_patterns", "forbidden_added_patterns_source_only",
  "test_commands", "verify_commands", "max_files", "max_added_lines", "max_repair_cycles", "timeout_minutes",
  "max_budget_usd", "notes", "type", "regression_test", "modifiable_tests", "require_investigation", "required_tests", "expected_failure",
]);
export const TASK_TYPES = ["feature", "bugfix"];



export function validateTask(input) {
  const errors = [];
  const e = (m) => errors.push(m);
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, errors: ["task must be a JSON object"], task: null };
  for (const k of Object.keys(input)) if (!KEYS.has(k)) e(`unknown key "${k}"`);
  if (input.schema_version !== 1) e("schema_version must be 1");
  if (typeof input.id !== "string" || !ID_RE.test(input.id)) e("id must be 3-49 chars: lowercase letters, digits, hyphens");
  const str = (k, max, min = 1) => {
    if (typeof input[k] !== "string" || input[k].trim().length < min || input[k].length > max) e(`${k} must be a string of ${min}-${max} characters`);
    else if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input[k])) e(`${k} contains control characters`);
  };
  str("title", 120); str("goal", 4000, 20); str("proven_when", 1000, 10);

  const globList = (k, { required, max }) => {
    const v = input[k];
    if (v === undefined) { if (required) e(`${k} is required`); return []; }
    if (!Array.isArray(v) || v.length === 0 || v.length > max) { e(`${k} must be a list of 1-${max} paths`); return []; }
    const out = [];
    for (const g of v) {
      if (typeof g !== "string" || g.length > 200 || !GLOB_RE.test(g)) { e(`${k}: invalid path pattern ${JSON.stringify(g)}`); continue; }
      if (g.startsWith("/") || g.split("/").some((s) => s === ".." || s === ".")) { e(`${k}: ${g} must be relative with no dot segments`); continue; }
      out.push(g);
    }
    return out;
  };
  const allowed = globList("allowed_paths", { required: true, max: 20 });
  globList("forbidden_paths", { required: false, max: 40 });
  for (const g of allowed) {
    const segs = g.split("/");
    if (segs.length < 2) e(`allowed_paths: ${g} must name a directory and a file`);
    // Wildcards only in the last segment, or as a trailing "/**" under at least three literal directories: a pattern can never
    // reach across to a sibling directory (billing, finance, ...) because no directory segment is ever a wildcard.
    const dirs = segs.slice(0, -1);
    if (dirs.some((x) => /[*?]/.test(x) && x !== "**")) e(`allowed_paths: ${g} has a wildcard inside a directory name`);
    const star2 = dirs.indexOf("**");
    if (star2 !== -1 && (star2 !== dirs.length - 1 || star2 < 3)) e(`allowed_paths: ${g} may only end in "/**" under at least three literal directories`);
    if (segs[segs.length - 1] === "**" && segs.length - 1 < 3) e(`allowed_paths: ${g} is too broad ("**" needs three literal directories before it)`);
    const literal = segs.filter((x) => !/[*?]/.test(x));
    if (/[*?]/.test(g) && segs.slice(0, -1).filter((x) => !/[*?]/.test(x)).length < 3) e(`allowed_paths: ${g} uses a wildcard in a directory with fewer than three literal levels`);
    // the literal directories and the concretised pattern must not be protected
    const concrete = g.replace(/\*\*/g, "zz").replace(/[*?]/g, "z");
    for (const probe of [concrete, literal.join("/") + "/zz.js"]) {
      const r = protectedReason(probe);
      if (r) { e(`allowed_paths: ${g} overlaps a protected area (${r.rule}: ${r.why})`); break; }
    }
  }

  if (input.type !== undefined && !TASK_TYPES.includes(input.type)) e(`type must be one of ${TASK_TYPES.join(", ")}`);
  const type = input.type ?? "feature";
  const covered = (p) => allowed.some((g) => matchesGlob(g, p));
  if (input.regression_test !== undefined) {
    const rt = input.regression_test;
    if (typeof rt !== "string" || !GLOB_RE.test(rt) || /[*?]/.test(rt)) e("regression_test must be one literal path");
    else {
      if (!isTestFile(rt)) e("regression_test must be a test file");
      if (!covered(rt)) e("regression_test must be inside allowed_paths");
      if (protectedReason(rt)) e("regression_test is in a protected area");
    }
  }
  if (type === "bugfix" && input.regression_test === undefined) e("a bugfix task needs regression_test (the new failing-then-passing test)");
  if (type === "feature" && input.regression_test !== undefined) e("regression_test is only for bugfix tasks");
  if (input.modifiable_tests !== undefined) {
    if (!Array.isArray(input.modifiable_tests) || input.modifiable_tests.length > 3) e("modifiable_tests must be a list of at most 3 existing test files");
    else for (const t of input.modifiable_tests) {
      if (typeof t !== "string" || !GLOB_RE.test(t) || /[*?]/.test(t)) { e(`modifiable_tests: ${JSON.stringify(t)} must be one literal path`); continue; }
      if (!isTestFile(t)) e(`modifiable_tests: ${t} is not a test file`);
      if (!covered(t)) e(`modifiable_tests: ${t} must be inside allowed_paths`);
      const r = protectedReason(t); if (r) e(`modifiable_tests: ${t} is protected (${r.rule})`);
    }
  }
  // The tests the publisher must SEE run. Features list their new tests; a bug fix defaults to its regression test.
  let required = input.required_tests;
  if (required === undefined && type === "bugfix" && typeof input.regression_test === "string") required = [input.regression_test];
  if (required === undefined) e("required_tests is required: the new test file(s) the publisher must see run and pass");
  else if (!Array.isArray(required) || required.length < 1 || required.length > 3) e("required_tests must list 1-3 test files");
  else for (const t of required) {
    if (typeof t !== "string" || !GLOB_RE.test(t) || /[*?]/.test(t)) { e(`required_tests: ${JSON.stringify(t)} must be one literal path`); continue; }
    if (!/^src\/(?:.*\/)?__tests__\/.*\.jsx?$/.test(t) || !/\.(test|spec)\.jsx?$/.test(t)) e(`required_tests: ${t} must be src/**/__tests__/**/*.test.js(x): the only place the repo's vitest config looks`);
    if (!covered(t)) e(`required_tests: ${t} must be inside allowed_paths`);
    if (protectedReason(t)) e(`required_tests: ${t} is in a protected area`);
  }
  if (type === "bugfix" && required && input.regression_test && !required.includes(input.regression_test)) e("required_tests must include the regression_test");
  if (type === "bugfix") {
    const ef = input.expected_failure;
    if (typeof ef !== "string" || ef.trim().length < 6 || ef.length > 200) e("a bugfix task needs expected_failure: text (6-200 chars) the red test's assertion message must contain");
    else if (/[\u0000-\u001f]/.test(ef)) e("expected_failure contains control characters");
  } else if (input.expected_failure !== undefined) e("expected_failure is only for bugfix tasks");
  if (input.require_investigation !== undefined && typeof input.require_investigation !== "boolean") e("require_investigation must be true or false");

  // forbidden_added_patterns apply to every added line. forbidden_added_patterns_source_only apply to NON-test files only: a test that
  // proves "this field is not exported" has to be able to NAME the field, while the shipped source must not mention it at all.
  for (const key of ["forbidden_added_patterns", "forbidden_added_patterns_source_only"]) {
    if (input[key] === undefined) continue;
    if (!Array.isArray(input[key]) || input[key].length > 30) e(`${key} must be a list of at most 30 regular expressions`);
    else for (const s of input[key]) {
      if (typeof s !== "string" || s.length === 0 || s.length > 200) { e(`${key}: each entry must be a non-empty string of at most 200 characters`); continue; }
      try { new RegExp(s); } catch { e(`${key}: invalid regular expression ${JSON.stringify(s)}`); }
    }
  }

  const cmds = (k, { required }) => {
    const v = input[k];
    if (v === undefined) { if (required) e(`${k} is required`); return; }
    if (!Array.isArray(v) || v.length === 0 || v.length > 10) { e(`${k} must be a list of 1-10 commands`); return; }
    for (const c of v) if (!isAllowedCommand(c)) e(`${k}: command not allowed: ${JSON.stringify(c)}`);
  };
  cmds("test_commands", { required: true });
  cmds("verify_commands", { required: false });

  const num = (k, min, max, int = true) => {
    if (input[k] === undefined) return;
    if (typeof input[k] !== "number" || !Number.isFinite(input[k]) || input[k] < min || input[k] > max || (int && !Number.isInteger(input[k]))) e(`${k} must be ${int ? "an integer" : "a number"} between ${min} and ${max}`);
  };
  num("max_files", 1, 15); num("max_added_lines", 1, 3000); num("max_repair_cycles", 0, MAX_REPAIR_CYCLES);
  num("timeout_minutes", 5, 60); num("max_budget_usd", 0.5, 25, false);
  if (input.notes !== undefined && (typeof input.notes !== "string" || input.notes.length > 2000)) e("notes must be a string of at most 2000 characters");

  if (errors.length) return { ok: false, errors, task: null };
  return {
    ok: true, errors: [],
    task: {
      ...input,
      type,
      required_tests: required,
      modifiable_tests: input.modifiable_tests ?? [],
      require_investigation: input.require_investigation ?? true,
      forbidden_paths: input.forbidden_paths ?? [],
      forbidden_added_patterns: input.forbidden_added_patterns ?? [],
      forbidden_added_patterns_source_only: input.forbidden_added_patterns_source_only ?? [],
      verify_commands: input.verify_commands ?? [...DEFAULT_VERIFY_COMMANDS],
      max_files: input.max_files ?? 6,
      max_added_lines: input.max_added_lines ?? 600,
      max_repair_cycles: input.max_repair_cycles ?? MAX_REPAIR_CYCLES,
      timeout_minutes: input.timeout_minutes ?? 30,
      max_budget_usd: input.max_budget_usd ?? 5,
    },
  };
}
