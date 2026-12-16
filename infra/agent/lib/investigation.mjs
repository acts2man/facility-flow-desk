// Investigation stage output: validation, trusted enrichment, rendering, and the link to the implementation stage.
//
// The model proposes; this module decides. Every path the model names must exist in the index (or be a plausible new file), the
// protected-path verdict is recomputed here and never taken from the model, dependents and tests come from the index, and every
// string is length-limited and stripped of control characters. A report that touches a protected area is marked
// `needs_elevated_review` and the implementation stage refuses to start from it.

import { validateTask } from "./task.mjs";
import { protectedReason, matchesGlob, reviewReason } from "./policy.mjs";
import { isTestFile } from "./testPolicy.mjs";
import { checkIndex, deps, testsFor } from "./archIndex.mjs";

export const REPORT_VERSION = 1;
const CTRL = new RegExp("[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069\\u200b-\\u200f\\ufeff]", "g");
const clean = (s, max) => String(s ?? "").replace(CTRL, "").slice(0, max);
const PATH_RE = /^[A-Za-z0-9_.\-/@+]+$/;

/** The model's final message -> JSON object (fenced ```json block or the whole text). */
export function extractJson(text) {
  const s = String(text ?? "");
  const fenced = /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(s);
  for (const cand of [fenced?.[1], s.trim(), s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1)]) {
    if (!cand) continue;
    try { const v = JSON.parse(cand); if (v && typeof v === "object" && !Array.isArray(v)) return v; } catch { /* next */ }
  }
  return null;
}

function list(raw, key, max, errors, item) {
  const v = raw[key];
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > max) { errors.push(`${key} must be a list of at most ${max}`); return []; }
  return v.map((x, i) => item(x, i)).filter((x) => x !== null);
}

export function validateInvestigation({ raw, task, index, root, sourceSha }) {
  const errors = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, errors: ["investigation is not a JSON object"], report: null };
  const err = (m) => errors.push(m);
  const known = (p) => !!index.files[p];
  const NEW_TEST_RE = /^src\/(?:.*\/)?__tests__\/.*\.test\.jsx?$/;   // where this repository's vitest config looks
  const pathField = (x, key, { mustExist = true, test = null, where = "" } = {}) => {
    const p = x?.[key];
    const at = where ? ` in ${where}` : "";
    if (typeof p !== "string" || !PATH_RE.test(p) || p.length > 200 || p.startsWith("/") || p.includes("..")) { err(`bad path ${JSON.stringify(String(p).slice(0, 60))}${at}`); return null; }
    if (mustExist && !known(p)) { err(`path not in the codebase index: ${p}${at}`); return null; }
    if (test === true && !isTestFile(p)) { err(`${p} is not a test file${at}`); return null; }
    return p;
  };

  const summary = clean(raw.summary, 1000), understanding = clean(raw.understanding, 2000);
  if (summary.length < 10) err("summary missing (a string of 10-1000 characters)");
  if (understanding.length < 20) err("understanding missing (a string of at least 20 characters)");
  const probable_cause = clean(raw.probable_cause, 1500);
  if (task.type === "bugfix" && probable_cause.length < 20) err("a bug investigation needs a probable_cause");

  const affected = list(raw, "affected", 20, errors, (x) => { const p = pathField(x, "path", { mustExist: false, where: "affected" }); return p ? { path: p, exists: known(p), reason: clean(x.reason, 300) } : null; });
  if (affected.length === 0) err("affected must name at least one file (objects with path and reason, including NEW files)");
  const related = list(raw, "related", 30, errors, (x) => { const p = pathField(x, "path", { where: "related" }); return p ? { path: p, reason: clean(x.reason, 300) } : null; });
  const existing_tests = list(raw, "existing_tests", 20, errors, (x) => { const p = pathField(x, "path", { test: true, where: "existing_tests" }); return p ? { path: p, covers: clean(x.covers, 300) } : null; });
  const new_tests_needed = list(raw, "new_tests_needed", 3, errors, (x) => {
    const p = pathField(x, "path", { mustExist: false, test: true, where: "new_tests_needed" }); if (!p) return null;
    if (!NEW_TEST_RE.test(p)) { err(`new_tests_needed: ${p} must be src/**/__tests__/**/*.test.js (or .test.jsx): the only place this repository's test runner looks`); return null; }
    if (known(p)) { err(`new_tests_needed: ${p} already exists; new_tests_needed lists tests that do NOT exist yet (an existing test you want edited goes in proposed_modifiable_tests)`); return null; }
    return { path: p, description: clean(x.description, 400) };
  });
  if (new_tests_needed.length === 0) err("new_tests_needed must name at least one test to write (1-3 NEW test files under src/**/__tests__/)");
  const db_dependencies = list(raw, "db_dependencies", 30, errors, (x) => (typeof x?.name === "string" ? { kind: ["table", "rpc", "entity", "bucket"].includes(x.kind) ? x.kind : "other", name: clean(x.name, 80), note: clean(x.note, 200) } : null));
  const permissions = list(raw, "permissions", 20, errors, (x) => (typeof x?.gate === "string" ? { gate: clean(x.gate, 80), note: clean(x.note, 200) } : null));
  const plan = list(raw, "plan", 15, errors, (x) => (typeof x === "string" ? clean(x, 400) : null));
  if (plan.length === 0) err("plan must have at least one step (a list of strings)");
  const risks = list(raw, "risks", 10, errors, (x) => (typeof x === "string" ? clean(x, 300) : null));
  const proposed_modifiable_tests = list(raw, "proposed_modifiable_tests", 3, errors, (x) => {
    if (typeof x === "string" && PATH_RE.test(x) && known(x) && isTestFile(x)) return x;
    const why = typeof x !== "string" || !PATH_RE.test(x) ? "it must be a repository-relative path string" : !isTestFile(x) ? "it is not a test file" : "it does not exist in the repository";
    err(`bad modifiable test ${JSON.stringify(String(x).slice(0, 60))}: ${why}. proposed_modifiable_tests lists EXISTING test files that need editing; a NEW test goes in new_tests_needed (under src/**/__tests__/). Use [] if no existing test needs editing.`);
    return null;
  });
  const proposed_allowed_paths = list(raw, "proposed_allowed_paths", 20, errors, (x) => (typeof x === "string" && PATH_RE.test(x.replace(/\*/g, "")) && x.length <= 200 ? x : (err(`bad allowed path ${JSON.stringify(String(x).slice(0, 60))}`), null)));
  if (proposed_allowed_paths.length === 0) err("proposed_allowed_paths must be present (1-20 file paths: every non-protected affected file and every new test file)");
  const regression_test = raw.regression_test === undefined ? undefined : pathField({ p: raw.regression_test }, "p", { mustExist: false, test: true, where: "regression_test" });
  if (task.type === "bugfix" && !regression_test) err("a bug investigation needs a regression_test path");

  // Consistency the implementation stage will demand later, checked now so the model can fix it: the approved required tests are planned, and
  // every non-protected file to change is inside the proposed allow-list. (Protected files are reported, never allowed.)
  const planned = new Set(new_tests_needed.map((t) => t.path));
  for (const rt of task.required_tests ?? []) if (!planned.has(rt)) err(`new_tests_needed does not include the approved required test ${rt}: plan to write exactly that file (the publisher must see it run)`);
  const covered = (pth) => proposed_allowed_paths.some((g) => g === pth || matchesGlob(g, pth));
  for (const a of affected) if (!protectedReason(a.path) && proposed_allowed_paths.length && !covered(a.path)) err(`proposed_allowed_paths does not cover affected file ${a.path}: add that exact path`);
  for (const t of new_tests_needed) if (proposed_allowed_paths.length && !covered(t.path)) err(`proposed_allowed_paths does not cover new test ${t.path}: add that exact path`);

  // The proposed allow-list must itself be a valid, unprotected task allow-list.
  const expected_failure = clean(raw.expected_failure, 200);
  if (task.type === "bugfix" && expected_failure.length < 6) err("a bug investigation needs expected_failure (text the failing assertion message will contain)");
  const probe = validateTask({ schema_version: 1, id: "probe-task", title: "probe", goal: "probe goal for validation", proven_when: "probe proof text", allowed_paths: proposed_allowed_paths.length ? proposed_allowed_paths : ["src/probe/probe/probe.js"], test_commands: ["npx vitest run"],
    required_tests: new_tests_needed.map((t) => t.path).filter((p) => /\.(test|spec)\./.test(p)).slice(0, 3),
    ...(task.type === "bugfix" ? { type: "bugfix", regression_test, expected_failure } : {}), ...(proposed_modifiable_tests.length ? { modifiable_tests: proposed_modifiable_tests } : {}) });
  if (!probe.ok) for (const m of probe.errors) err(`proposed task shape: ${m}`);

  if (errors.length) return { ok: false, errors, report: null };

  // Trusted facts: recomputed here, never read from the model.
  const protected_hits = [];
  // Review-tier paths count here too. The agent MAY write them, but the report
  // must still go to elevated review and the release gate still holds the
  // result for a person - "implemented by the agent" is not "released by it".
  const hit = (path) => protectedReason(path) ?? reviewReason(path);
  for (const a of affected) { const r = hit(a.path); if (r) protected_hits.push({ path: a.path, rule: r.rule, why: r.why }); }
  for (const t of [...new_tests_needed.map((x) => x.path), ...proposed_modifiable_tests]) { const r = hit(t); if (r) protected_hits.push({ path: t, rule: r.rule, why: r.why }); }
  const computed_dependents = affected.filter((a) => a.exists).map((a) => ({ path: a.path, importedBy: deps(index, a.path, 1).importedBy.map((d) => d.path).slice(0, 25), tests: testsFor(index, a.path) }));
  const modelSaidElevated = raw.needs_elevated_review === true;
  const needs = protected_hits.length > 0 || modelSaidElevated;
  const stale = checkIndex({ index, root });
  const report = {
    schema_version: REPORT_VERSION, task_id: task.id, type: task.type, source_sha: sourceSha, index_tree: index.tree_sha,
    status: needs ? "needs_elevated_review" : "ready",
    elevated_reason: needs ? clean(protected_hits.length ? `protected paths: ${protected_hits.map((h) => h.path).join(", ")}` : raw.elevated_reason, 600) : "",
    summary, understanding, probable_cause, affected, related, db_dependencies, permissions, existing_tests, new_tests_needed,
    proposed_allowed_paths, proposed_modifiable_tests, regression_test: regression_test ?? undefined, expected_failure: expected_failure || undefined, plan, risks,
    computed: { protected_hits, scope_gaps: (task.allowed_paths ?? []).filter((g) => !proposed_allowed_paths.includes(g) && !affected.some((a) => a.path === g) && !new_tests_needed.some((t) => t.path === g)), dependents: computed_dependents, index_fresh: stale.fresh, index_drift: stale.counts ?? null },
  };
  return { ok: true, errors: [], report };
}

const md = (s) => String(s).replace(/[`*_<>\[\]|@#]/g, (c) => `\\${c}`);
export function renderInvestigation(r) {
  const L = (xs, f) => (xs.length ? xs.map(f).join("\n") : "- (none)");
  return [
    `# Investigation: ${md(r.task_id)} (${r.type})`, "", `**Status:** ${r.status}${r.elevated_reason ? ` — ${md(r.elevated_reason)}` : ""}`, `Snapshot: \`${r.source_sha}\``, "",
    "## Summary", md(r.summary), "", "## Understanding", md(r.understanding), ...(r.probable_cause ? ["", "## Probable cause", md(r.probable_cause)] : []), "",
    "## Files to change", L(r.affected, (a) => `- \`${a.path}\`${a.exists ? "" : " (new)"} — ${md(a.reason)}`), "",
    "## Related (read-only)", L(r.related, (a) => `- \`${a.path}\` — ${md(a.reason)}`), "",
    "## Database objects", L(r.db_dependencies, (d) => `- ${d.kind} \`${d.name}\` ${md(d.note)}`), "",
    "## Permission gates", L(r.permissions, (d) => `- \`${d.gate}\` ${md(d.note)}`), "",
    "## Existing tests", L(r.existing_tests, (t) => `- \`${t.path}\` — ${md(t.covers)}`), "",
    "## New tests needed", L(r.new_tests_needed, (t) => `- \`${t.path}\` — ${md(t.description)}`), "",
    "## Verified by the harness (not by the model)",
    ...(r.computed.scope_gaps?.length ? [`- NOTE: the owner's task lists paths this report does not support: ${r.computed.scope_gaps.map((g) => `\`${g}\``).join(", ")} (the implementation stage will refuse until the task is narrowed or the report updated)`] : []),
    L(r.computed.protected_hits, (h) => `- PROTECTED \`${h.path}\` (${h.rule})`),
    L(r.computed.dependents, (d) => `- \`${d.path}\` is imported by ${d.importedBy.length} module(s); direct tests: ${d.tests.direct.length}`),
    `- index fresh: ${r.computed.index_fresh}`, "",
    "## Plan", r.plan.map((p, i) => `${i + 1}. ${md(p)}`).join("\n"), "", "## Risks", L(r.risks, (x) => `- ${md(x)}`), "",
    "## Proposed task limits", `allowed_paths: ${r.proposed_allowed_paths.map((p) => `\`${p}\``).join(", ")}`, `modifiable_tests: ${r.proposed_modifiable_tests.map((p) => `\`${p}\``).join(", ") || "(none)"}`, "",
  ].join("\n");
}

/** Implementation may start only from a fresh, ready report for the same snapshot, task and type, and may only NARROW the report. */
export function investigationCoversTask({ report, task, sourceSha }) {
  const why = [];
  if (!report || report.schema_version !== REPORT_VERSION) return { ok: false, why: ["investigation report missing or from another version"] };
  if (report.status !== "ready") why.push(`investigation status is ${report.status}${report.elevated_reason ? ` (${report.elevated_reason})` : ""}: needs elevated human review, not an agent run`);
  if (report.task_id !== task.id) why.push("investigation is for a different task");
  if (report.type !== task.type) why.push("investigation is for a different task type");
  if (report.source_sha !== sourceSha) why.push("investigation was made for a different commit: re-run the investigation");
  const prop = new Set(report.proposed_allowed_paths ?? []);
  for (const g of task.allowed_paths) if (!prop.has(g) && !(report.affected ?? []).some((a) => a.path === g) && !(report.new_tests_needed ?? []).some((t) => t.path === g)) why.push(`allowed path not supported by the investigation: ${g}`);
  const mod = new Set(report.proposed_modifiable_tests ?? []);
  for (const t of task.modifiable_tests ?? []) if (!mod.has(t)) why.push(`modifiable test not supported by the investigation: ${t}`);
  if (task.type === "bugfix" && report.regression_test !== task.regression_test) why.push("regression_test differs from the investigation");
  const planned = new Set((report.new_tests_needed ?? []).map((t) => t.path));
  for (const t of task.required_tests ?? []) if (!planned.has(t)) why.push(`required test not planned by the investigation: ${t}`);
  return { ok: why.length === 0, why };
}

/** A starting point for a human to review: the task fields the investigation supports. */
export function proposeTask({ report, title, goal, proven_when }) {
  return {
    schema_version: 1, id: report.task_id, type: report.type, title, goal, proven_when,
    allowed_paths: report.proposed_allowed_paths, ...(report.proposed_modifiable_tests.length ? { modifiable_tests: report.proposed_modifiable_tests } : {}),
    ...(report.type === "bugfix" ? { regression_test: report.regression_test } : {}),
    required_tests: report.new_tests_needed.map((t) => t.path).filter((p) => /\.(test|spec)\./.test(p)).slice(0, 3),
    ...(report.type === "bugfix" ? { expected_failure: report.expected_failure } : {}),
    test_commands: [`npx vitest run ${report.new_tests_needed[0].path}`],
  };
}
