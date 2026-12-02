// Architecture index: a deterministic, machine-built map of the CRM source (modules, imports, reverse imports, exports, database
// objects touched, permission gates used, routes, tests, docs) joined with a small curated domain map. It is rebuilt from the
// snapshot at the start of every run, so it cannot be stale for a run; `checkIndex` detects drift when files change afterwards,
// and `validateDomains` detects a curated map that no longer matches the code. Static analysis by regex: it finds candidates for
// the investigator to read, it does not prove anything.

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { protectedReason, reviewReason, changeTier, matchesGlob } from "./policy.mjs";
import { isTestFile } from "./testPolicy.mjs";
import { gitSafeEnv } from "./gitEnv.mjs";

export const INDEX_VERSION = 1;
const SRC_RE = /^(src\/.*\.(jsx?|tsx?|mjs)|supabase\/functions\/.*\.(ts|js))$/;
const DOC_RE = /^(docs\/(?!archive\/|agent\/).*\.md|src\/[A-Za-z_]+\.md|[A-Z_]+\.md)$/;
const EXTS = ["", ".js", ".jsx", ".ts", ".tsx", ".mjs", "/index.js", "/index.jsx", "/index.ts", "/index.tsx"];
const MAX_BYTES = 600_000;

const git = (root, args) => execFileSync("git", ["-c", "core.quotepath=off", ...args], { cwd: root, maxBuffer: 256 * 1024 * 1024, env: gitSafeEnv() });

/** [{ path, sha }] of every tracked file (index version, NUL-safe). */
export function trackedFiles(root) {
  return git(root, ["ls-files", "-s", "-z"]).toString("utf8").split("\0").filter(Boolean).map((r) => {
    const m = /^(\d+) ([0-9a-f]+) (\d)\t([\s\S]*)$/.exec(r);
    return m ? { mode: m[1], sha: m[2], path: m[4] } : null;
  }).filter((f) => f && f.mode !== "120000" && f.mode !== "160000");
}

export function kindOf(p) {
  if (isTestFile(p)) return "test";
  if (p.startsWith("supabase/functions/")) return "edge-function";
  if (p.startsWith("src/pages/")) return "page";
  if (p.startsWith("src/components/")) return "component";
  if (p.startsWith("src/hooks/")) return "hook";
  if (p.startsWith("src/lib/")) return "lib";
  if (p.startsWith("src/contexts/")) return "context";
  return "other";
}

function resolveImport(from, spec, fileSet) {
  let base;
  if (spec.startsWith("@/")) base = "src/" + spec.slice(2);
  else if (spec.startsWith(".")) base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  else return null;
  for (const e of EXTS) if (fileSet.has(base + e)) return base + e;
  return null;
}

const IMPORT_RES = [/\bimport\s+(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']/g, /\bexport\s+(?:\*|\{[^}]*\})\s+from\s+["']([^"']+)["']/g, /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g, /\bvi\.mock\(\s*["']([^"']+)["']/g];
const uniq = (a) => [...new Set(a)];
const all = (re, text, g = 1) => uniq([...text.matchAll(re)].map((m) => m[g]));

export function analyseSource(file, text, fileSet) {
  const imports = uniq(IMPORT_RES.flatMap((re) => all(re, text)).map((s) => resolveImport(file, s, fileSet)).filter(Boolean));
  const exports = uniq([
    ...all(/\bexport\s+(?:async\s+)?(?:const|let|function\*?|class)\s+([A-Za-z_$][\w$]*)/g, text),
    ...(/\bexport\s+default\b/.test(text) ? ["default"] : []),
  ]).slice(0, 60);
  const entities = uniq([
    ...all(/\bentities\.([A-Za-z_]\w*)/g, text).map((n) => `entity:${n}`),
    ...all(/\.rpc\(\s*["'`]([\w]+)["'`]/g, text).map((n) => `rpc:${n}`),
    ...all(/\.from\(\s*["'`]([\w-]+)["'`]\s*\)/g, text).map((n) => `table-or-bucket:${n}`),
  ]).slice(0, 60);
  const gates = uniq([...text.matchAll(/\b(can[A-Z]\w+|isSupervisorAccess|getAccessibleDepartments|is[A-Z]\w*(?:Access|Admin|Exec)\w*)\b/g)].map((m) => m[1])).slice(0, 40);
  const routes = [...text.matchAll(/<Route\s+path=["']([^"']+)["'][^>]*element=\{<\s*([A-Za-z_$][\w$]*)/g)].map((m) => ({ path: m[1], component: m[2] }));
  return { imports, exports, entities, gates, routes };
}

function docInfo(root, p) {
  let t = ""; try { t = fs.readFileSync(path.join(root, p), "utf8").slice(0, 200_000); } catch { /* skip */ }
  const heads = [...t.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => m[1].trim().slice(0, 120));
  return { path: p, title: heads[0] ?? p, headings: heads.slice(0, 40) };
}

export function loadDomains(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, "docs/agent/context/domains.json"), "utf8")).domains ?? []; } catch { return []; }
}

export function buildIndex({ root, domains = loadDomains(root) }) {
  const tracked = trackedFiles(root);
  const fileSet = new Set(tracked.map((f) => f.path));
  const files = {}, docs = [], routes = [];
  for (const f of tracked) {
    if (DOC_RE.test(f.path)) { docs.push(docInfo(root, f.path)); continue; }
    if (!SRC_RE.test(f.path)) continue;
    let text = ""; try { const buf = fs.readFileSync(path.join(root, f.path)); if (buf.length <= MAX_BYTES) text = buf.toString("utf8"); } catch { /* unreadable */ }
    const a = analyseSource(f.path, text, fileSet);
    for (const r of a.routes) routes.push({ ...r, file: f.path });
    // The agent needs the TIER, not just a yes/no: "review" means implement it
    // and expect a person to merge, which is a different plan from "blocked".
    const prot = protectedReason(f.path) ?? reviewReason(f.path);
    files[f.path] = { sha: f.sha, kind: kindOf(f.path), imports: a.imports, importedBy: [], exports: a.exports, entities: a.entities, gates: a.gates, protected: prot ? prot.rule : null, tier: changeTier(f.path), domain: domains.find((d) => (d.globs ?? []).some((g) => matchesGlob(g, f.path)))?.id ?? null };
  }
  const tests = {};
  for (const [p, f] of Object.entries(files)) for (const t of f.imports) if (files[t]) {
    files[t].importedBy.push(p);
    if (f.kind === "test") (tests[t] ??= []).push(p);
  }
  for (const f of Object.values(files)) f.importedBy.sort();
  let tree = null, commit = null;
  try { tree = git(root, ["rev-parse", "HEAD^{tree}"]).toString().trim(); commit = git(root, ["rev-parse", "HEAD"]).toString().trim(); } catch { /* no commit */ }
  return { schema_version: INDEX_VERSION, tree_sha: tree, commit, counts: { files: Object.keys(files).length, docs: docs.length, routes: routes.length }, files, tests, docs, routes, domains };
}

/** Compare an index with the repository as it is now. Never throws; `fresh` is true only when every indexed file is unchanged. */
export function checkIndex({ index, root }) {
  if (!index || index.schema_version !== INDEX_VERSION) return { fresh: false, reason: "index missing or from another version", changed: [], added: [], removed: [] };
  const now = new Map(trackedFiles(root).filter((f) => SRC_RE.test(f.path)).map((f) => [f.path, f.sha]));
  const changed = [], removed = [], added = [];
  for (const [p, f] of Object.entries(index.files)) { if (!now.has(p)) removed.push(p); else if (now.get(p) !== f.sha) changed.push(p); }
  for (const p of now.keys()) if (!index.files[p]) added.push(p);
  const fresh = !changed.length && !removed.length && !added.length;
  return { fresh, reason: fresh ? "" : "source files changed since the index was built (run: arch.mjs reindex)", changed: changed.slice(0, 50), added: added.slice(0, 50), removed: removed.slice(0, 50), counts: { changed: changed.length, added: added.length, removed: removed.length } };
}

/** The curated domain map against the code: dead globs, missing docs, files in no domain, shape errors. */
export function validateDomains({ index, domains, root }) {
  const problems = [];
  const ids = new Set();
  for (const d of domains) {
    if (!d || typeof d.id !== "string" || !/^[a-z0-9-]+$/.test(d.id)) { problems.push(`domain with a bad id ${JSON.stringify(d?.id)}`); continue; }
    if (ids.has(d.id)) problems.push(`duplicate domain ${d.id}`); ids.add(d.id);
    if (typeof d.description !== "string" || d.description.length < 10) problems.push(`${d.id}: description missing`);
    if (!Array.isArray(d.globs) || !d.globs.length) problems.push(`${d.id}: no globs`);
    for (const g of d.globs ?? []) if (!Object.keys(index.files).some((p) => matchesGlob(g, p))) problems.push(`${d.id}: glob matches nothing (dead): ${g}`);
    for (const doc of d.docs ?? []) if (!fs.existsSync(path.join(root, doc))) problems.push(`${d.id}: doc not found: ${doc}`);
  }
  const uncovered = Object.entries(index.files).filter(([p, f]) => f.domain === null && f.kind !== "test").map(([p]) => p);
  return { ok: problems.length === 0 && uncovered.length === 0, problems, uncovered: uncovered.slice(0, 100), uncoveredCount: uncovered.length };
}

// ---- queries (pure over an index) ------------------------------------------------------------------------------------
const tokens = (q) => uniq(String(q).toLowerCase().split(/[^a-z0-9_$]+/).filter((t) => t.length > 2));

export function search(index, query, limit = 25) {
  const ts = tokens(query);
  const scored = [];
  for (const [p, f] of Object.entries(index.files)) {
    let score = 0; const why = [];
    for (const t of ts) {
      if (p.toLowerCase().includes(t)) { score += 3; why.push(`path~${t}`); }
      if (f.exports.some((x) => x.toLowerCase().includes(t))) { score += 3; why.push(`export~${t}`); }
      if (f.entities.some((x) => x.toLowerCase().includes(t))) { score += 3; why.push(`db~${t}`); }
      if (f.gates.some((x) => x.toLowerCase().includes(t))) { score += 2; why.push(`gate~${t}`); }
    }
    if (score) scored.push({ path: p, kind: f.kind, domain: f.domain, protected: f.protected, score, why: uniq(why).slice(0, 6) });
  }
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  const docs = (index.docs ?? []).map((d) => ({ d, s: ts.reduce((n, t) => n + (d.path.toLowerCase().includes(t) ? 3 : 0) + d.headings.filter((h) => h.toLowerCase().includes(t)).length, 0) })).filter((x) => x.s).sort((a, b) => b.s - a.s).slice(0, 8).map((x) => ({ path: x.d.path, title: x.d.title }));
  const rts = (index.routes ?? []).filter((r) => ts.some((t) => r.path.toLowerCase().includes(t) || r.component.toLowerCase().includes(t))).slice(0, 10);
  return { files: scored.slice(0, limit), docs, routes: rts };
}

export function deps(index, file, depth = 2) {
  const walk = (key) => {
    const seen = new Map(); let frontier = [file];
    for (let d = 1; d <= depth && frontier.length; d++) {
      const next = [];
      for (const cur of frontier) for (const n of index.files[cur]?.[key] ?? []) if (!seen.has(n) && n !== file) { seen.set(n, d); next.push(n); }
      frontier = next;
    }
    return [...seen].map(([p, d]) => ({ path: p, depth: d, kind: index.files[p]?.kind, protected: index.files[p]?.protected ?? null }));
  };
  return { file, known: !!index.files[file], imports: walk("imports"), importedBy: walk("importedBy") };
}

export function testsFor(index, file) {
  const direct = index.tests[file] ?? [];
  const viaImporters = (index.files[file]?.importedBy ?? []).flatMap((p) => index.tests[p] ?? []);
  return { direct, viaImporters: uniq(viaImporters).filter((t) => !direct.includes(t)) };
}

export function describeFile(index, file) {
  const f = index.files[file]; if (!f) return null;
  const domain = (index.domains ?? []).find((d) => d.id === f.domain) ?? null;
  return { path: file, ...f, domainInfo: domain && { id: domain.id, description: domain.description, docs: domain.docs ?? [], tables: domain.tables ?? [], protected: !!domain.protected } };
}
