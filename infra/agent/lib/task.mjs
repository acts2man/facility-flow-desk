// Structured task format for the autonomous developer (schema_version 1).
//
// A task is a small JSON file written by a human. It is validated in three places: the launcher (before anything starts),
// the agent container (before work starts) and the trusted publisher (which uses its OWN copy of the task file, never the
// one inside the agent's output). Unknown keys are refused so a typo cannot silently widen a task.

import { HARD_DENY_GLOBS, matchesAny } from "./policy.mjs";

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
  "schema_version", "id", "title", "goal", "proven_when", "allowed_paths", "forbidden_paths", "forbidden_added_patterns",
  "test_commands", "verify_commands", "max_files", "max_added_lines", "max_repair_cycles", "timeout_minutes",
  "max_budget_usd", "notes",
]);

/** The literal path up to the first wildcard, used to refuse allow-globs that overlap the hard-deny list. */
const literalPrefix = (g) => g.split("/").filter((s) => !/[*?]/.test(s)).join("/");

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
    const firstWild = segs.findIndex((s) => s.includes("**"));
    if (firstWild !== -1 && firstWild < 2) e(`allowed_paths: ${g} is too broad ("**" needs two literal directories before it)`);
    if (matchesAny(HARD_DENY_GLOBS, literalPrefix(g)) || matchesAny(HARD_DENY_GLOBS, g)) e(`allowed_paths: ${g} overlaps a protected path`);
  }

  if (input.forbidden_added_patterns !== undefined) {
    if (!Array.isArray(input.forbidden_added_patterns) || input.forbidden_added_patterns.length > 30) e("forbidden_added_patterns must be a list of at most 30 regular expressions");
    else for (const s of input.forbidden_added_patterns) {
      if (typeof s !== "string" || s.length === 0 || s.length > 200) { e("forbidden_added_patterns: each entry must be a non-empty string of at most 200 characters"); continue; }
      try { new RegExp(s); } catch { e(`forbidden_added_patterns: invalid regular expression ${JSON.stringify(s)}`); }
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
      forbidden_paths: input.forbidden_paths ?? [],
      forbidden_added_patterns: input.forbidden_added_patterns ?? [],
      verify_commands: input.verify_commands ?? [...DEFAULT_VERIFY_COMMANDS],
      max_files: input.max_files ?? 6,
      max_added_lines: input.max_added_lines ?? 600,
      max_repair_cycles: input.max_repair_cycles ?? MAX_REPAIR_CYCLES,
      timeout_minutes: input.timeout_minutes ?? 30,
      max_budget_usd: input.max_budget_usd ?? 5,
    },
  };
}
