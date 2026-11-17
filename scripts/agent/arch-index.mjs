#!/usr/bin/env node
// Usage: node scripts/agent/arch-index.mjs [--check] [--search "<words>"]
// Builds the architecture index for the current checkout and checks the curated domain map (docs/agent/context/domains.json) against
// it: dead globs, missing docs, files that belong to no domain. Exit 1 when the map has drifted, so it can gate a CI step or a review.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, validateDomains, loadDomains, search } from "../../infra/agent/lib/archIndex.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const index = buildIndex({ root });
if (args.includes("--search")) { console.log(JSON.stringify(search(index, args[args.indexOf("--search") + 1] ?? ""), null, 1)); process.exit(0); }
const v = validateDomains({ index, domains: loadDomains(root), root });
console.log(JSON.stringify({ counts: index.counts, domain_map_ok: v.ok, problems: v.problems, files_in_no_domain: v.uncoveredCount, examples: v.uncovered.slice(0, 20) }, null, 1));
process.exit(args.includes("--check") && !v.ok ? 1 : 0);
