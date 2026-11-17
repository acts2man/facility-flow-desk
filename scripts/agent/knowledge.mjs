#!/usr/bin/env node
// The knowledge store's command line: add a record, re-pin one whose evidence has changed, check the store, or query it.
//
//   node scripts/agent/knowledge.mjs check [--strict]
//   node scripts/agent/knowledge.mjs query [--topic t] [--domain d] [--table t] [--text "words"]
//   node scripts/agent/knowledge.mjs add --id <kebab-id> --topic <t> --provenance <level> --statement "..." \
//        [--evidence a.js,b.md] [--domains x,y] [--tables a,b] [--by <who>] [--how-to-verify "..."] [--what-would-answer-it "..."] [--max-age-days N]
//   node scripts/agent/knowledge.mjs repin --id <kebab-id> [--verified-at YYYY-MM-DD]
//
// WHY `add` EXISTS. A finished engineering task is the only moment when someone has actually read the code and knows what is
// true. `add` is how that run leaves the finding behind for the next one, with its evidence pinned, instead of the knowledge
// living in a pull request description nobody reads again. `check` is what keeps the store honest in CI.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadKnowledge, loadBaseline, validateKnowledge, checkFreshness, queryKnowledge, makeEntry, LEVELS } from "../../infra/agent/lib/knowledge.mjs";
import { buildIndex } from "../../infra/agent/lib/archIndex.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FILE = path.join(ROOT, "docs/agent/context/knowledge.json");
const args = process.argv.slice(2);
const cmd = args[0];
const opt = (n, d = undefined) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const list = (n) => (opt(n, "") || "").split(",").map((s) => s.trim()).filter(Boolean);
const out = (v) => console.log(JSON.stringify(v, null, 1));
const save = (k) => fs.writeFileSync(FILE, JSON.stringify({ ...k, entries: [...k.entries].sort((a, b) => a.id.localeCompare(b.id)) }, null, 1) + "\n");

const knowledge = loadKnowledge(ROOT);

if (cmd === "check") {
  const v = validateKnowledge({ knowledge, root: ROOT, index: buildIndex({ root: ROOT }), baseline: loadBaseline(ROOT) });
  const f = checkFreshness({ knowledge, root: ROOT });
  const gone = f.stale.filter((s) => s.reasons.some((r) => r.startsWith("evidence file is gone")));
  out({ entries: knowledge.entries.length, valid: v.ok, problems: v.problems, fresh: f.fresh_count, stale: f.stale, evidence_missing: gone.map((g) => g.id) });
  // Shape errors and vanished evidence fail. A changed evidence file does NOT fail the build: the record simply stops being
  // served as fact until someone re-reads it and runs `repin`. Failing here would make every CLAUDE.md edit a red build.
  process.exit(!v.ok || gone.length || (args.includes("--strict") && f.stale.length) ? 1 : 0);
}

if (cmd === "query") {
  out(queryKnowledge(knowledge, { topic: opt("--topic", null), domain: opt("--domain", null), table: opt("--table", null), text: opt("--text", null) }, { root: ROOT }));
  process.exit(0);
}

if (cmd === "add") {
  const id = opt("--id"), provenance = opt("--provenance");
  if (!id || !LEVELS.includes(provenance)) { console.error(`--id and --provenance (${LEVELS.join("|")}) are required`); process.exit(64); }
  if (knowledge.entries.some((e) => e.id === id)) { console.error(`${id} already exists; use repin or choose another id`); process.exit(65); }
  const entry = makeEntry({
    root: ROOT, id, topic: opt("--topic", "general"), statement: opt("--statement", ""), provenance,
    evidence: list("--evidence"), domains: list("--domains"), tables: list("--tables"),
    addedBy: opt("--by", "agent"), howToVerify: opt("--how-to-verify", null), whatWouldAnswerIt: opt("--what-would-answer-it", null),
    verifiedAt: opt("--verified-at", null), maxAgeDays: opt("--max-age-days") ? Number(opt("--max-age-days")) : null,
  });
  const next = { ...knowledge, entries: [...knowledge.entries, entry] };
  const v = validateKnowledge({ knowledge: next, root: ROOT, index: buildIndex({ root: ROOT }), baseline: loadBaseline(ROOT) });
  if (!v.ok) { console.error("refusing to add:\n- " + v.problems.join("\n- ")); process.exit(66); }
  save(next);
  out({ added: entry.id, provenance: entry.provenance, evidence: entry.evidence.map((e) => e.path) });
  process.exit(0);
}

if (cmd === "repin") {
  const id = opt("--id");
  const e = knowledge.entries.find((x) => x.id === id);
  if (!e) { console.error(`no record with id ${id}`); process.exit(65); }
  const repinned = makeEntry({
    root: ROOT, id: e.id, topic: e.topic, statement: e.statement, provenance: e.provenance,
    evidence: (e.evidence ?? []).map((x) => x.path), domains: e.domains ?? [], tables: e.tables ?? [],
    addedBy: e.added_by, addedAt: e.added_at, howToVerify: e.how_to_verify ?? null, whatWouldAnswerIt: e.what_would_answer_it ?? null,
    verifiedAt: opt("--verified-at", new Date().toISOString().slice(0, 10)), maxAgeDays: e.max_age_days ?? null,
  });
  repinned.repinned_at = opt("--verified-at", new Date().toISOString().slice(0, 10));
  save({ ...knowledge, entries: knowledge.entries.map((x) => (x.id === id ? repinned : x)) });
  out({ repinned: id, evidence: repinned.evidence });
  process.exit(0);
}

console.error("usage: knowledge.mjs check|query|add|repin   (see the file header)");
process.exit(64);
