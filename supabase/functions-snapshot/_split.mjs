#!/usr/bin/env node
/**
 * _split.mjs — split a raw Postgres function dump into one .sql file per function.
 *
 * Reads `_dump.sql` from this directory. The dump is a concatenation of
 * `CREATE OR REPLACE FUNCTION public.<name>(...) ... $function$ ... $function$`
 * (or `$fix$`-delimited) blocks, one after another.
 *
 * For each block we:
 *   - extract the function name (the identifier after `public.`),
 *   - write it to `<name>.sql` (overloaded names get `_2`, `_3`, ... suffixes
 *     so every signature is preserved as its own file),
 *   - normalize a non-standard closing dollar-quote tag (e.g. `$fix$`) back to
 *     `$function$` for consistency — but ONLY when that is safe, i.e. the body
 *     does not itself contain the literal `$function$`.
 *
 * Usage:  node _split.mjs
 */

import { readFileSync, writeFileSync, readdirSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DUMP_PATH = join(__dirname, "_dump.sql");

const BOUNDARY = /CREATE OR REPLACE FUNCTION/g;

function readDump() {
  try {
    return readFileSync(DUMP_PATH, "utf8");
  } catch (err) {
    console.error(`\nCould not read ${DUMP_PATH}`);
    console.error("Paste the raw dump there first, then re-run: node _split.mjs\n");
    process.exit(1);
  }
}

/** Split the dump into blocks, each starting at a `CREATE OR REPLACE FUNCTION`. */
function splitBlocks(text) {
  const starts = [];
  let m;
  BOUNDARY.lastIndex = 0;
  while ((m = BOUNDARY.exec(text)) !== null) {
    starts.push(m.index);
  }
  const blocks = [];
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    const end = i + 1 < starts.length ? starts[i + 1] : text.length;
    const block = text.slice(start, end).trim();
    if (block) blocks.push(block);
  }
  return blocks;
}

/**
 * Trim a block to end exactly at its closing dollar-quote delimiter.
 *
 * The dump may arrive as a psql table export, in which case each block carries
 * trailing chrome after the function body (whitespace padding, the row's `|`
 * border, and the next row's `| name | args |` cell prefix that sits before the
 * next CREATE boundary). The function body is delimited by a balanced pair of
 * dollar-quote tags (`$function$ ... $function$`); pg_get_functiondef guarantees
 * the body never contains its own delimiter, so the SECOND occurrence of the tag
 * is the true end of the statement. Everything after it is chrome — drop it.
 */
function trimToFunctionBody(block) {
  const open = block.match(/\$([A-Za-z0-9_]*)\$/);
  if (!open) return block; // no dollar-quote body — leave as-is
  const tag = open[0];
  const closeIdx = block.indexOf(tag, open.index + tag.length);
  if (closeIdx === -1) return block; // unbalanced — leave as-is rather than guess
  return block.slice(0, closeIdx + tag.length);
}

/** Pull the function name from `... FUNCTION public.<name>(`. */
function extractName(block) {
  const m = block.match(/CREATE OR REPLACE FUNCTION\s+(?:public\.)?("?)([A-Za-z0-9_]+)\1\s*\(/);
  return m ? m[2] : null;
}

/**
 * Normalize a non-`$function$` dollar-quote delimiter back to `$function$`,
 * but only when the body does not already contain the literal `$function$`
 * (which would make the rewrite unsafe by creating a premature close).
 */
function normalizeDelimiter(block) {
  // Already uses $function$ as its delimiter (or contains it for any reason) —
  // leave untouched; renaming could collide with existing tokens.
  if (block.includes("$function$")) return { block, normalized: false };

  // Find the body delimiter tag. Prefer the one introduced by `AS $tag$`,
  // falling back to the first dollar-quote token in the block.
  let tag = null;
  const asMatch = block.match(/\bAS\s+\$([A-Za-z0-9_]*)\$/);
  if (asMatch) {
    tag = asMatch[1];
  } else {
    const first = block.match(/\$([A-Za-z0-9_]*)\$/);
    if (first) tag = first[1];
  }

  if (tag === null || tag === "function") return { block, normalized: false };

  const open = `$${tag}$`;
  // Must be a balanced pair (open + close) to be a real delimiter.
  const count = block.split(open).length - 1;
  if (count < 2) return { block, normalized: false };

  const rewritten = block.split(open).join("$function$");
  return { block: rewritten, normalized: true };
}

function main() {
  const text = readDump();
  const blocks = splitBlocks(text);

  if (blocks.length === 0) {
    console.error("No `CREATE OR REPLACE FUNCTION` blocks found in _dump.sql.");
    process.exit(1);
  }

  // Clean out previously generated .sql files so re-runs are deterministic.
  for (const f of readdirSync(__dirname)) {
    if (f.endsWith(".sql") && f !== "_dump.sql") {
      unlinkSync(join(__dirname, f));
    }
  }

  const used = new Map(); // base name -> times seen
  const collisions = [];
  let normalizedCount = 0;
  let written = 0;

  for (const rawBlock of blocks) {
    const raw = trimToFunctionBody(rawBlock);
    const name = extractName(raw);
    if (!name) {
      console.warn("Skipped a block — could not extract function name:");
      console.warn("  " + raw.slice(0, 80).replace(/\n/g, " ") + " ...");
      continue;
    }

    const { block, normalized } = normalizeDelimiter(raw);
    if (normalized) normalizedCount++;

    const seen = used.get(name) || 0;
    used.set(name, seen + 1);

    let fileName;
    if (seen === 0) {
      fileName = `${name}.sql`;
    } else {
      fileName = `${name}_${seen + 1}.sql`;
      collisions.push(`${name} -> ${fileName}`);
    }

    const body = block.endsWith("\n") ? block : block + "\n";
    writeFileSync(join(__dirname, fileName), body, "utf8");
    written++;
  }

  console.log(`\nDatabase functions snapshot — split complete.`);
  console.log(`  Functions written : ${written}`);
  console.log(`  Delimiters normalized ($fix$ -> $function$): ${normalizedCount}`);
  if (collisions.length) {
    console.log(`  Overload collisions handled (${collisions.length}):`);
    for (const c of collisions) console.log(`    - ${c}`);
  } else {
    console.log(`  Overload collisions handled : 0`);
  }
  console.log("");
}

main();
