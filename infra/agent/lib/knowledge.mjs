// The knowledge store: what the engineering agent is allowed to BELIEVE about this CRM, and on what grounds.
//
// WHY PROVENANCE IS THE POINT. An index of files and a dump of the schema say what EXISTS. They do not say "billing never
// controls occupancy" or "RLS is not the inbox gate" - the rules that make a change safe or unsafe. Those statements come from
// three very different places: code that can be re-read and proved, documents a person wrote (which can be out of date), and
// beliefs nobody has checked. Mixing them is how an agent ends up confidently wrong, so every record here carries one of five
// levels, and the two weakest ones are never served as fact:
//
//   verified_code   computed from, or quoted out of, committed source. Evidence paths are pinned by git blob sha; when the file
//                   changes the record goes STALE and stops being authoritative until someone re-checks it.
//   verified_live   read from the live database by read-only introspection (docs/agent/context/db-baseline.json). Carries the
//                   date it was read and goes stale after max_age_days.
//   documented      a person wrote it down in a repository document (CLAUDE.md and friends). Pinned by sha like code, because a
//                   document that has been edited since is no longer evidence for what it used to say.
//   assumption      a working belief. NEVER authoritative. Must carry how_to_verify so it can be promoted or dropped.
//   open_question   a known hole. NEVER authoritative. Must carry what_would_answer_it.
//
// Pure apart from reading files and git. No network, no database.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { trackedFiles } from "./archIndex.mjs";

export const KNOWLEDGE_VERSION = 1;
export const LEVELS = ["verified_code", "verified_live", "documented", "assumption", "open_question"];
export const AUTHORITATIVE_LEVELS = ["verified_code", "verified_live", "documented"];
const DEFAULT_MAX_AGE_DAYS = 120;
const ID_RE = /^[a-z][a-z0-9-]{3,60}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function loadKnowledge(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, "docs/agent/context/knowledge.json"), "utf8")); }
  catch { return { schema_version: KNOWLEDGE_VERSION, entries: [] }; }
}
export function loadBaseline(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, "docs/agent/context/db-baseline.json"), "utf8")); }
  catch { return null; }
}

/** path -> git blob sha for every tracked file (so evidence can be pinned without storing file contents). */
export function blobShas(root) {
  const m = new Map();
  for (const f of trackedFiles(root)) m.set(f.path, f.sha);
  return m;
}

const daysBetween = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / 86_400_000);

const headingKey = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * The text of ONE section of a markdown document: the matched heading and its OWN body, stopping at the next heading of any
 * level. Subsections are therefore NOT included. Returns null when no heading matches.
 *
 * WHY: a `documented` record cites a section, not a file. Pinning CLAUDE.md's whole blob sha would mark every record stale the
 * next time anyone adds an unrelated section to it - which is noise, and noise is how a staleness signal gets ignored.
 *
 * WHY THE SPAN EXCLUDES SUBSECTIONS: a `##` section of this document runs to the next `##`, which in CLAUDE.md means tens of
 * thousands of characters and dozens of `###` subsections that have nothing to do with the record. Pinning that is barely
 * narrower than pinning the file: measured on "## 10. USER ROLES AND ACCESS", 57798 characters against 1482 for its own body.
 * A record whose claim lives in a subsection must cite THAT subsection's heading, which is the tighter and truer pin anyway.
 */
export function sectionText(root, filePath, heading) {
  let text = "";
  try { text = fs.readFileSync(path.join(root, filePath), "utf8"); } catch { return null; }
  const lines = text.split("\n");
  const want = headingKey(heading);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (!m) continue;
    if (headingKey(m[2]) === want || headingKey(m[2]).startsWith(want)) { start = i; break; }
  }
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^#{1,6}\s+/.test(lines[i])) { end = i; break; }
  return lines.slice(start, end).join("\n");
}

/** The sha that pins one piece of evidence: a sha1 of the cited SECTION when a heading is given, else the file's git blob sha. */
export function evidenceSha(root, ev, shas = blobShas(root)) {
  if (ev?.heading) {
    const sec = sectionText(root, ev.path, ev.heading);
    return sec === null ? null : crypto.createHash("sha1").update(sec).digest("hex");
  }
  return shas.get(ev?.path) ?? null;
}

/**
 * Shape and rule check. Returns { ok, problems[] }. Deliberately strict: a record that cannot be checked is a record that
 * will be believed forever, which is the failure this file exists to prevent.
 */
export function validateKnowledge({ knowledge, root, index = null, baseline = null }) {
  const problems = [];
  const entries = Array.isArray(knowledge?.entries) ? knowledge.entries : null;
  if (!entries) return { ok: false, problems: ["knowledge.json has no entries array"] };
  if (knowledge.schema_version !== KNOWLEDGE_VERSION) problems.push(`schema_version must be ${KNOWLEDGE_VERSION}`);
  const shas = blobShas(root);
  const domains = new Set((index?.domains ?? []).map((d) => d.id));
  const tables = new Set([...(baseline?.tables ?? []).map((t) => t.name), ...Object.keys(index?.dbTables ?? {})]);
  const ids = new Set();
  for (const e of entries) {
    const at = (m) => problems.push(`${e?.id ?? "<no id>"}: ${m}`);
    if (!ID_RE.test(e?.id ?? "")) { at("id must be kebab-case, 4-61 chars"); continue; }
    if (ids.has(e.id)) at("duplicate id");
    ids.add(e.id);
    if (!LEVELS.includes(e.provenance)) at(`provenance must be one of ${LEVELS.join(", ")}`);
    if (typeof e.statement !== "string" || e.statement.trim().length < 20) at("statement must be at least 20 characters");
    if (e.statement && e.statement.length > 1200) at("statement is longer than 1200 characters; split it");
    if (typeof e.topic !== "string" || !e.topic) at("topic is required");
    if (!DATE_RE.test(e.added_at ?? "")) at("added_at must be YYYY-MM-DD");
    if (typeof e.added_by !== "string" || !e.added_by) at("added_by is required (who or what recorded this)");
    for (const d of e.domains ?? []) if (domains.size && !domains.has(d)) at(`unknown domain ${d}`);
    for (const t of e.tables ?? []) if (tables.size && !tables.has(t)) at(`unknown table ${t}`);
    const ev = e.evidence ?? [];
    if (!Array.isArray(ev)) { at("evidence must be an array"); continue; }
    if (["verified_code", "documented"].includes(e.provenance)) {
      if (!ev.length) at(`${e.provenance} needs at least one evidence path`);
      for (const x of ev) {
        if (!x?.path) { at("evidence needs a path"); continue; }
        if (!shas.has(x.path)) at(`evidence path is not a tracked file: ${x.path}`);
        else if (!/^[0-9a-f]{40}$/.test(x.sha ?? "")) at(`evidence ${x.path} must pin a 40-character sha`);
        else if (x.heading && sectionText(root, x.path, x.heading) === null) at(`evidence ${x.path} has no section matching the heading ${JSON.stringify(x.heading)}`);
      }
    }
    if (e.provenance === "verified_live") {
      if (!DATE_RE.test(e.verified_at ?? "")) at("verified_live needs verified_at (YYYY-MM-DD)");
      if (e.max_age_days != null && !(Number.isInteger(e.max_age_days) && e.max_age_days > 0)) at("max_age_days must be a positive integer");
      if (!e.how_to_verify) at("verified_live needs how_to_verify (the read-only query or the baseline field)");
    }
    if (e.provenance === "assumption" && !e.how_to_verify) at("an assumption must say how_to_verify");
    if (e.provenance === "open_question" && !e.what_would_answer_it) at("an open_question must say what_would_answer_it");
  }
  return { ok: problems.length === 0, problems };
}

/**
 * Freshness, per record. A record whose evidence has changed is not wrong - it is UNVERIFIED, which is a different thing and
 * must be said differently. `today` is injected so the result is deterministic in a test.
 */
export function checkFreshness({ knowledge, root, today = new Date().toISOString().slice(0, 10) }) {
  const shas = blobShas(root);
  const out = [];
  for (const e of knowledge.entries ?? []) {
    const reasons = [];
    for (const x of e.evidence ?? []) {
      if (!shas.has(x.path)) { reasons.push(`evidence file is gone: ${x.path}`); continue; }
      const now = evidenceSha(root, x, shas);
      if (now === null) reasons.push(`evidence section is gone: ${x.path} "${x.heading}"`);
      else if (x.sha && now !== x.sha) reasons.push(`evidence changed since it was recorded: ${x.path}${x.heading ? ` ("${x.heading}")` : ""}`);
    }
    if (e.provenance === "verified_live" && DATE_RE.test(e.verified_at ?? "")) {
      const age = daysBetween(e.verified_at, today);
      const max = e.max_age_days ?? DEFAULT_MAX_AGE_DAYS;
      if (age > max) reasons.push(`read from live ${age} days ago (max ${max}); re-read it`);
    }
    out.push({ id: e.id, provenance: e.provenance, stale: reasons.length > 0, reasons });
  }
  return { entries: out, stale: out.filter((x) => x.stale), fresh_count: out.filter((x) => !x.stale).length };
}

/**
 * Which records does THIS change have to re-pin? A record is listed when it is stale AND one of the files it cites is in
 * `changedFiles`. That second condition is the whole point: a record staled by an earlier change belongs to whoever made that
 * change, and failing a build over it would turn every documentation edit into a red build for the next person along.
 *
 * `freshness` is passed in rather than recomputed so the caller pays for the git read once.
 */
export function recordsNeedingRepin({ knowledge, freshness, changedFiles }) {
  const changed = changedFiles instanceof Set ? changedFiles : new Set(changedFiles ?? []);
  const stale = new Map((freshness?.stale ?? []).map((s) => [s.id, s]));
  const out = [];
  for (const e of knowledge.entries ?? []) {
    if (!stale.has(e.id)) continue;
    const hits = (e.evidence ?? []).map((x) => x.path).filter((pth) => changed.has(pth));
    if (hits.length) out.push({ id: e.id, provenance: e.provenance, changed_evidence: hits, reasons: stale.get(e.id).reasons });
  }
  return out;
}

/** True only for a record an agent may state as fact. */
export function isAuthoritative(entry, freshness = null) {
  if (!AUTHORITATIVE_LEVELS.includes(entry?.provenance)) return false;
  const f = freshness?.entries?.find((x) => x.id === entry.id);
  return !(f?.stale);
}

/**
 * Query the store. Returns { facts, unverified, questions } so a caller cannot accidentally mix them: `facts` are
 * authoritative and fresh, `unverified` are assumptions plus stale records, `questions` are the known holes.
 */
export function queryKnowledge(knowledge, { topic = null, domain = null, table = null, text = null } = {}, { root = null, today = undefined } = {}) {
  const freshness = root ? checkFreshness({ knowledge, root, today }) : null;
  const words = (text ?? "").toLowerCase().split(/[^a-z0-9_]+/).filter((w) => w.length > 2);
  const hit = (e) => {
    if (topic && e.topic !== topic) return false;
    if (domain && !(e.domains ?? []).includes(domain)) return false;
    if (table && !(e.tables ?? []).includes(table)) return false;
    if (words.length) {
      const hay = `${e.id} ${e.topic} ${e.statement} ${(e.tables ?? []).join(" ")} ${(e.domains ?? []).join(" ")}`.toLowerCase();
      if (!words.some((w) => hay.includes(w))) return false;
    }
    return true;
  };
  const matched = (knowledge.entries ?? []).filter(hit);
  const facts = [], unverified = [], questions = [];
  for (const e of matched) {
    const f = freshness?.entries?.find((x) => x.id === e.id);
    const row = { id: e.id, topic: e.topic, statement: e.statement, provenance: e.provenance, evidence: (e.evidence ?? []).map((x) => x.path), tables: e.tables ?? [], domains: e.domains ?? [] };
    if (e.provenance === "open_question") questions.push({ ...row, what_would_answer_it: e.what_would_answer_it });
    else if (!AUTHORITATIVE_LEVELS.includes(e.provenance)) unverified.push({ ...row, how_to_verify: e.how_to_verify ?? null, reason: "assumption - not verified" });
    else if (f?.stale) unverified.push({ ...row, reason: f.reasons.join("; "), how_to_verify: e.how_to_verify ?? null });
    else facts.push(row);
  }
  return { facts, unverified, questions };
}

/** Build a well-formed record, pinning the evidence shas as they are now. Used by scripts/agent/knowledge.mjs. */
export function makeEntry({ root, id, topic, statement, provenance, evidence = [], domains = [], tables = [], addedBy, addedAt = new Date().toISOString().slice(0, 10), howToVerify = null, whatWouldAnswerIt = null, verifiedAt = null, maxAgeDays = null }) {
  const shas = blobShas(root);
  const entry = {
    id, topic, statement: String(statement).trim(), provenance,
    domains: [...domains].sort(), tables: [...tables].sort(),
    evidence: evidence.map((p) => {
      const ev = typeof p === "string" ? { path: p } : { path: p.path, ...(p.heading ? { heading: p.heading } : {}) };
      return { ...ev, sha: evidenceSha(root, ev, shas) };
    }),
    added_at: addedAt, added_by: addedBy,
  };
  if (howToVerify) entry.how_to_verify = howToVerify;
  if (whatWouldAnswerIt) entry.what_would_answer_it = whatWouldAnswerIt;
  if (provenance === "verified_live") { entry.verified_at = verifiedAt ?? addedAt; if (maxAgeDays) entry.max_age_days = maxAgeDays; }
  return entry;
}
