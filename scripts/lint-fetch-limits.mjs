#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Fetch-limit guard — static lint for src/**/*.{js,jsx}
//
// Supabase (via PostgREST) caps EVERY request at 1,000 rows, silently — no
// error, just fewer rows than asked for. This has already caused two
// production bugs (see CLAUDE.md): Deposit Matching silently dropped 266 of
// 475 deposits, and the Profitability Report silently dropped ~1,900 of 2,913
// invoices — in both cases invisibly, with a plausible-looking (wrong) number
// on screen.
//
// This lint fails a `base44.entities.<Entity>.list(sort, N)` or
// `.filter(query, sort, N)` call site whose literal N is >= 1000, UNLESS it is
// inside src/lib/paginatedFetch.js itself (the one place allowed to ask for a
// full page — everything else must go through listAll()/filterAll()/
// paginate() from that module instead of a raw entity call).
//
// It intentionally does NOT flag calls with no limit argument at all (e.g.
// `.list()`, `.filter(query)`) or a limit under 1000 — those aren't proven
// unsafe by inspection alone (many are tiny reference tables, or genuinely
// bounded lookups), and flagging every one of them would bury real findings
// in noise. See docs/PAGINATED_FETCH_AUDIT.md for the manual audit that
// covers that broader, judgment-dependent case.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const EXEMPT_FILE = path.join("src", "lib", "paginatedFetch.js");
const LIMIT_THRESHOLD = 1000;

function listSourceFiles() {
  const out = execSync('grep -rl "base44.entities" src --include=*.jsx --include=*.js', {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return out
    .split("\n")
    .filter(Boolean)
    .filter((f) => !f.includes("__tests__") && f !== EXEMPT_FILE);
}

// Extract the balanced-paren argument list starting at the "(" index in src.
function extractArgs(src, openParenIdx) {
  let depth = 0;
  let argStart = openParenIdx + 1;
  const args = [];
  let inStr = null;
  for (let i = openParenIdx; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      if (c === "\\") { i++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { inStr = c; continue; }
    if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") {
      depth--;
      if (depth === 0 && c === ")") {
        const last = src.slice(argStart, i).trim();
        if (last.length) args.push(last);
        return { args };
      }
    } else if (c === "," && depth === 1) {
      args.push(src.slice(argStart, i).trim());
      argStart = i + 1;
    }
  }
  return null;
}

function lineNumberAt(src, index) {
  return src.slice(0, index).split("\n").length;
}

const callRe = /base44\.entities\.(\w+|\[[^\]]+\])(\?)?\.(list|filter)\(/g;
const violations = [];

for (const relFile of listSourceFiles()) {
  const file = path.join(repoRoot, relFile);
  const src = fs.readFileSync(file, "utf8");
  let m;
  callRe.lastIndex = 0;
  while ((m = callRe.exec(src))) {
    const method = m[3];
    const openParenIdx = m.index + m[0].length - 1;
    const parsed = extractArgs(src, openParenIdx);
    if (!parsed) continue;
    const { args } = parsed;
    // list(sort, limit, offset) / filter(query, sort, limit, offset)
    const limitIdx = method === "list" ? 1 : 2;
    const limitArg = args[limitIdx];
    if (limitArg && /^\d+$/.test(limitArg) && parseInt(limitArg, 10) >= LIMIT_THRESHOLD) {
      violations.push({
        file: relFile,
        line: lineNumberAt(src, m.index),
        entity: m[1],
        method,
        limit: limitArg,
      });
    }
  }
}

if (violations.length) {
  console.error(
    `\nFetch-limit guard: found ${violations.length} call(s) requesting >= ${LIMIT_THRESHOLD} rows directly from a base44 entity.\n` +
    `Supabase silently caps every request at 1,000 rows — a raw .list()/.filter() call with a limit\n` +
    `>= 1,000 looks like "give me everything" but is NOT. Use listAll() / filterAll() / paginate()\n` +
    `from src/lib/paginatedFetch.js instead, which page past the cap.\n`
  );
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}  base44.entities.${v.entity}.${v.method}(..., ${v.limit})`);
  }
  console.error("");
  process.exit(1);
}

console.log("Fetch-limit guard: OK — no raw entity call requests >= 1,000 rows outside paginatedFetch.js.");
