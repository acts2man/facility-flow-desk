#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Circular-import guard — static lint for src/**/*.{js,jsx}
//
// A cycle between ES modules is not automatically fatal: if every read of an
// imported binding happens inside a function that runs later, the cycle
// resolves fine. It becomes a CRASH when one module's TOP-LEVEL code reads a
// binding from a module that is still mid-evaluation — the binding is still in
// its temporal dead zone, and you get:
//
//     Cannot access 'X' before initialization
//
// ...where X is a minified name in the production bundle, from a stack with no
// useful frames. The page dies at import time, so an error boundary is the
// best case; there is nothing to retry and reloading does not help.
//
// A circular import is the textbook cause, and it is the one this guard covers.
// It was NOT the cause of the Payments outage — see docs/PAYMENTS_TDZ_CRASH.md.
// That crash was a plain use-before-declare inside one component body, and
// src/ has no import cycles at all today. This guard exists to keep that true,
// because the day a cycle does appear the failure looks identical and is far
// harder to find. The rules that actually catch the Payments defect class live
// in eslint.config.js (no-undef / no-use-before-define).
//
// The guard fails on ANY cycle among the guarded directories, not just cycles
// that happen to crash today. A cycle that is currently harmless is one
// refactor away from being the next outage, and "which cycles are the safe
// ones" is not a judgment worth re-making under deploy pressure.
//
// Usage:
//   node scripts/lint-import-cycles.mjs          # guarded dirs only (CI)
//   node scripts/lint-import-cycles.mjs --all    # report every cycle in src/
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const srcRoot = path.join(repoRoot, "src");

// Directories the guard FAILS on. Everything under src/ is still scanned (a
// cycle can travel through a page and back), but a cycle is only an error if
// at least one member lives here.
const GUARDED_DIRS = [
  path.join("src", "lib"),
  path.join("src", "hooks"),
  path.join("src", "components", "payments"),
];

const EXTENSIONS = [".js", ".jsx", ".ts", ".tsx"];
const reportAll = process.argv.includes("--all");

// ── file discovery ───────────────────────────────────────────────────────────
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__tests__") continue;
      walk(full, out);
    } else if (EXTENSIONS.includes(path.extname(entry.name))) {
      if (/\.(test|spec)\.[jt]sx?$/.test(entry.name)) continue;
      out.push(full);
    }
  }
  return out;
}

// ── import extraction ────────────────────────────────────────────────────────
// Strip comments and string bodies so a specifier mentioned in prose or in a
// string literal cannot register as an edge.
function stripNoise(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
}

// Only STATIC imports create the evaluation-order constraint that produces a
// TDZ crash. A dynamic import() is deferred by definition, so it breaks a
// cycle rather than forming one, and is deliberately not matched here.
const IMPORT_RE =
  /(?:^|[\s;}])import\s+(?:[^'"()]*?\sfrom\s+)?['"]([^'"]+)['"]/g;
const REEXPORT_RE = /(?:^|[\s;}])export\s+(?:\*|\{[^}]*\})\s*from\s+['"]([^'"]+)['"]/g;

function importSpecifiers(src) {
  const clean = stripNoise(src);
  const specs = [];
  for (const re of [IMPORT_RE, REEXPORT_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(clean))) specs.push(m[1]);
  }
  return specs;
}

// ── specifier resolution (mirrors the vite `@` alias + extension guessing) ───
function resolve(spec, fromFile) {
  let base;
  if (spec.startsWith("@/")) base = path.join(srcRoot, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  else return null; // bare package specifier — not our graph

  const candidates = [
    base,
    ...EXTENSIONS.map((e) => base + e),
    ...EXTENSIONS.map((e) => path.join(base, "index" + e)),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

// ── graph ────────────────────────────────────────────────────────────────────
const files = walk(srcRoot);
const graph = new Map();
for (const file of files) {
  const deps = new Set();
  for (const spec of importSpecifiers(fs.readFileSync(file, "utf8"))) {
    const target = resolve(spec, file);
    if (target && target !== file) deps.add(target);
  }
  graph.set(file, [...deps]);
}

// ── cycle detection (Tarjan-style DFS, reporting each elementary cycle once) ─
const cycles = [];
const seen = new Set();
const state = new Map(); // 0 = unvisited, 1 = on stack, 2 = done
const stack = [];

function recordCycle(nodes) {
  // Canonical rotation so the same cycle found from two entry points dedupes.
  const rels = nodes.map((n) => path.relative(repoRoot, n));
  let min = 0;
  for (let i = 1; i < rels.length; i++) if (rels[i] < rels[min]) min = i;
  const rotated = [...rels.slice(min), ...rels.slice(0, min)];
  const key = rotated.join(" -> ");
  if (seen.has(key)) return;
  seen.add(key);
  cycles.push(rotated);
}

function dfs(node) {
  state.set(node, 1);
  stack.push(node);
  for (const next of graph.get(node) || []) {
    const s = state.get(next) || 0;
    if (s === 1) {
      recordCycle(stack.slice(stack.indexOf(next)));
    } else if (s === 0) {
      dfs(next);
    }
  }
  stack.pop();
  state.set(node, 2);
}

for (const file of files) if ((state.get(file) || 0) === 0) dfs(file);

// ── reporting ────────────────────────────────────────────────────────────────
const isGuarded = (rel) => GUARDED_DIRS.some((d) => rel.startsWith(d + path.sep));
const failing = cycles.filter((c) => c.some(isGuarded));
const advisory = cycles.filter((c) => !c.some(isGuarded));

function printCycle(cycle, prefix = "  ") {
  console.error(`${prefix}${[...cycle, cycle[0]].join("\n" + prefix + "  -> ")}`);
}

if (reportAll && advisory.length) {
  console.error(`\nCircular imports outside the guarded directories (advisory, not failing):\n`);
  for (const c of advisory) {
    printCycle(c);
    console.error("");
  }
}

if (failing.length) {
  console.error(
    `\nCircular-import guard: found ${failing.length} cycle(s) involving ` +
      `${GUARDED_DIRS.join(", ")}.\n\n` +
      `A cycle here is a production crash waiting to happen: if any module in the\n` +
      `loop reads an imported binding at TOP LEVEL (a module-scope const built from\n` +
      `an import, not a read inside a function), the binding is still in its temporal\n` +
      `dead zone and the bundle throws "Cannot access 'X' before initialization" —\n` +
      `taking down the whole page, with a minified name and no usable stack.\n\n` +
      `Break the cycle properly: move the shared binding into its own leaf module\n` +
      `that both sides import, or defer the read into a function. Do NOT reorder\n` +
      `imports — that only changes which chunk wins on today's build.\n`
  );
  for (const c of failing) {
    printCycle(c);
    console.error("");
  }
  process.exit(1);
}

const scope = reportAll ? "src/" : GUARDED_DIRS.join(", ");
console.log(
  `Circular-import guard: OK — no cycles in ${scope}.` +
    (advisory.length && !reportAll
      ? ` (${advisory.length} cycle(s) elsewhere in src/; run with --all to list them.)`
      : "")
);
