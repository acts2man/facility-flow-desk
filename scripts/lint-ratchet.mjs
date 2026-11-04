#!/usr/bin/env node
// Whole-repo ESLint ratchet (see scripts/lib/lintRatchet.mjs).
//   node scripts/lint-ratchet.mjs            fail on any NEW error vs scripts/eslint-baseline.json
//   node scripts/lint-ratchet.mjs --update   rewrite the baseline (only ever lowers it; refuses to raise it)
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { countErrors, compare, total } from "./lib/lintRatchet.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = join(ROOT, "scripts/eslint-baseline.json");
const update = process.argv.includes("--update");

const r = spawnSync("npx", ["eslint", ".", "--quiet", "-f", "json", "--ignore-pattern", "dist/**", "--ignore-pattern", "node_modules/**"], {
  cwd: ROOT,
  encoding: "utf8",
  maxBuffer: 512 * 1024 * 1024,
  env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --max-old-space-size=4096`.trim() },
});
let results;
try {
  results = JSON.parse(r.stdout);
} catch {
  console.error("ESLint did not produce JSON (config or crash error?):\n" + (r.stderr || r.stdout).slice(0, 2000));
  process.exit(2);
}
const current = countErrors(results, ROOT);
const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")).files : {};
const { regressions, improvements } = compare(baseline, current);

if (update) {
  if (existsSync(BASELINE) && regressions.length) {
    console.error("Refusing to raise the baseline. New errors:\n" + regressions.map((x) => `  ${x.file}: ${x.was} -> ${x.now}`).join("\n"));
    process.exit(1);
  }
  const files = Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(BASELINE, JSON.stringify({ note: "Frozen pre-existing ESLint errors. May only decrease. See scripts/lib/lintRatchet.mjs.", total: total(files), files }, null, 2) + "\n");
  console.log(`Baseline written: ${total(files)} errors in ${Object.keys(files).length} files.`);
  process.exit(0);
}

if (regressions.length) {
  console.error(`Lint ratchet FAILED: ${regressions.length} file(s) have new ESLint errors.`);
  for (const x of regressions) console.error(`  ${x.file}: ${x.was} -> ${x.now}`);
  console.error("Fix the new errors (do not raise the baseline). Run `npx eslint <file> --quiet` for details.");
  process.exit(1);
}
console.log(`Lint ratchet OK: ${total(current)} errors (baseline ${total(baseline)})${improvements.length ? `; ${improvements.length} file(s) improved, consider \`--update\`` : ""}.`);
