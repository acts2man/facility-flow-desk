// The investigation report contract, written ONCE for the model: the schema text, the rules the validator enforces (with this task's
// real scope filled in), a worked example, and the repair prompt. The example is a real fixture that is validated by the tests against
// the real validator, so the prompt cannot drift away from validateInvestigation again (the second live run failed all three attempts
// because the model had been given a one-line field list and, on repair, only a bare list of errors).

export const TESTS_DIR_RULE = "src/**/__tests__/**/*.test.js (or .test.jsx): the only place this repository's test runner (vitest) looks";

/** Worked example on a FICTIONAL feature. `files` are the repo files it assumes (tests build a temp repo from them). */
export const EXAMPLE = {
  task: { id: "widget-csv-export", type: "feature", allowed_paths: ["src/components/widgets/WidgetTab.jsx", "src/lib/widgetCsv.js", "src/lib/__tests__/widgetCsv.test.js"], required_tests: ["src/lib/__tests__/widgetCsv.test.js"] },
  files: {
    "src/components/widgets/WidgetTab.jsx": 'import { loadWidgets } from "@/lib/widgetModel";\nexport default function WidgetTab() { return null; }\n',
    "src/lib/widgetModel.js": "export const loadWidgets = () => [];\n",
    "src/lib/__tests__/widgetModel.test.js": "import { it, expect } from 'vitest';\nit('loads', () => { expect(1).toBe(1); });\n",
  },
  report: {
    summary: "Add a CSV export button to the widget tab, built from the widgets the tab already loads.",
    understanding: "WidgetTab renders the rows returned by loadWidgets in src/lib/widgetModel.js. A pure model function can turn those rows into CSV text and the tab can download it, with no new queries.",
    affected: [{ path: "src/components/widgets/WidgetTab.jsx", reason: "add the Export CSV button" }, { path: "src/lib/widgetCsv.js", reason: "NEW pure module: rows to CSV text" }],
    related: [{ path: "src/lib/widgetModel.js", reason: "shape of the rows (read only)" }],
    db_dependencies: [{ kind: "entity", name: "Widget", note: "already loaded by the tab; no new query" }],
    permissions: [{ gate: "canViewWidgets", note: "unchanged: the button inherits the tab's gate" }],
    existing_tests: [{ path: "src/lib/__tests__/widgetModel.test.js", covers: "row loading (not changed)" }],
    new_tests_needed: [{ path: "src/lib/__tests__/widgetCsv.test.js", description: "header row, escaping of commas and quotes, formula-injection guard, empty input" }],
    proposed_allowed_paths: ["src/components/widgets/WidgetTab.jsx", "src/lib/widgetCsv.js", "src/lib/__tests__/widgetCsv.test.js"],
    proposed_modifiable_tests: [],
    plan: ["Write src/lib/widgetCsv.js with a pure rowsToCsv(rows) function", "Write src/lib/__tests__/widgetCsv.test.js", "Wire the Export CSV button in WidgetTab.jsx"],
    risks: ["CSV formula injection: cells starting with = + - @ must be neutralised"],
    needs_elevated_review: false, elevated_reason: "",
  },
};

const taskScope = (task) => [
  `Approved scope for THIS task (set by the owner):`,
  `  allowed_paths: ${JSON.stringify(task.allowed_paths)}`,
  `  required_tests (new test files the publisher must see run and pass): ${JSON.stringify(task.required_tests ?? [])}`,
  `  modifiable_tests (existing tests that may be edited): ${JSON.stringify(task.modifiable_tests ?? [])}`,
  ...(task.type === "bugfix" ? [`  regression_test: ${JSON.stringify(task.regression_test)}`, `  expected_failure: ${JSON.stringify(task.expected_failure)}`] : []),
];

export function schemaText(task) {
  return [
    "REPORT FORMAT. Reply with ONE JSON object inside a ```json block and nothing after it. Every field below is checked by a validator; an invalid report is sent back to you.",
    "",
    "{",
    '  "summary":        string, 10-1000 chars: what will change, in one or two sentences',
    '  "understanding":  string, at least 20 chars: how the existing code works (what you read)',
    ...(task.type === "bugfix" ? ['  "probable_cause": string, at least 20 chars (REQUIRED for bugs)'] : []),
    '  "affected":       [ { "path": string, "reason": string } ]   1-20 items, OBJECTS (not plain strings). EVERY file that must change, INCLUDING NEW FILES you will create (a new file need not exist yet).',
    '  "related":        [ { "path": string, "reason": string } ]   0-30 items. EXISTING files you read for context. Must already exist in the repository.',
    '  "db_dependencies":[ { "kind": "table"|"rpc"|"entity"|"bucket", "name": string, "note": string } ]   0-30 items',
    '  "permissions":    [ { "gate": string, "note": string } ]   permission gates that guard this feature (e.g. canViewX), 0-20 items',
    '  "existing_tests": [ { "path": string, "covers": string } ]   0-20 EXISTING test files that cover the affected code',
    `  "new_tests_needed":[ { "path": string, "description": string } ]  1-3 items. NEW test files to write. Each path MUST be ${TESTS_DIR_RULE}. These are the "required tests".`,
    '  "proposed_allowed_paths": [ string ]   1-20 file paths the implementation may change: every non-protected "affected" file AND every new test file. No wildcards unless a directory has 3 literal levels above it (e.g. src/components/transportation/*.jsx).',
    '  "proposed_modifiable_tests": [ string ]   0-3 EXISTING test files that need EDITING (they must already exist). A NEW test does NOT go here, it goes in new_tests_needed. Use [] if none.',
    ...(task.type === "bugfix" ? ['  "regression_test": string   the NEW test (path as in new_tests_needed) that fails because of the bug, REQUIRED', '  "expected_failure": string, 6-200 chars: text the failing assertion message will contain, REQUIRED'] : []),
    '  "plan":           [ string ]   1-15 steps',
    '  "risks":          [ string ]   0-10 items',
    '  "needs_elevated_review": boolean, "elevated_reason": string',
    "}",
    "",
    "RULES",
    "- Paths are repository-relative, with forward slashes, no leading slash, no '..'.",
    `- New test files go under ${TESTS_DIR_RULE}. Not src/lib/tests/, not next to the source file.`,
    "- Protected areas (billing, finance, payroll, payments, access control, auth, security, migrations, workflows, config, the agent's own tooling) can never be changed by the agent. If one must change, list it in \"affected\", set needs_elevated_review to true and explain. Do NOT put a protected file in proposed_allowed_paths and do not look for a way around the restriction: a person decides.",
    "- Your plan must create the approved required tests listed below (put them in new_tests_needed).",
    "",
    ...taskScope(task),
    "",
    "WORKED EXAMPLE (a fictional feature: copy the SHAPE, not the paths):",
    "```json", JSON.stringify(EXAMPLE.report, null, 2), "```",
    "",
    "SELF-CHECK (free, no model call): write your JSON to /tmp/report.json and run  node /opt/agent/tools/arch.mjs check-report < /tmp/report.json  until it prints OK. Then send the JSON as your final answer.",
  ].join("\n");
}

export function investigationPrompt(task) {
  return [
    `INVESTIGATE task ${task.id} (${task.type}). Do not change any file in the repository; you may write scratch files under /tmp.`, "",
    "REQUEST:", task.goal, "", "SUCCESS LOOKS LIKE:", task.proven_when, ...(task.notes ? ["", "NOTES:", task.notes] : []), "",
    "Use `node /opt/agent/tools/arch.mjs` (search, file, deps, tests, protected, stale) plus Read/Grep to learn how this part of the CRM works. Cite only files that exist (except new files you plan to create).", "",
    schemaText(task),
  ].join("\n");
}

/** Turns validator messages into guidance. The raw message is always kept first, so nothing is hidden. */
export function explainErrors(errors) {
  const hint = (e) => {
    if (/^bad path "undefined"/.test(e)) return 'each item of affected / related / existing_tests / new_tests_needed must be an OBJECT with a "path" string, e.g. {"path":"src/lib/x.js","reason":"..."}; plain strings or objects without "path" are rejected';
    if (/^bad path/.test(e)) return "a path must be a repository-relative string without spaces, a leading slash or '..'";
    if (/^bad modifiable test/.test(e)) return "";
    if (/path not in the codebase index/.test(e)) return 'this field takes EXISTING files only; a file you will create belongs in "affected" (and, for tests, "new_tests_needed")';
    if (/^summary missing/.test(e) || /^understanding missing/.test(e)) return "the field is absent, not a string, or too short; send the complete report again, not only the changed fields";
    if (/^proposed task shape: required_tests/.test(e)) return `derived from new_tests_needed: list 1-3 NEW test files, each ${TESTS_DIR_RULE}, and include each in proposed_allowed_paths`;
    if (/^proposed task shape/.test(e)) return "derived from proposed_allowed_paths / new_tests_needed: the allowed paths must be specific files (or a bounded directory pattern), outside every protected area, and must include the new test files";
    return "";
  };
  return errors.map((e) => { const h = hint(e); return h ? `- ${e}\n    -> ${h}` : `- ${e}`; }).join("\n");
}

export function repairInvestigationPrompt(task, { previousReply, errors, kind }) {
  const prev = String(previousReply ?? "").trim();
  return [
    `Your previous investigation report for task ${task.id} (${task.type}) was rejected by the validator. You are starting a NEW conversation: it does not remember anything, so everything you need is below.`, "",
    "REQUEST:", task.goal, "", "SUCCESS LOOKS LIKE:", task.proven_when, "",
    kind === "no-json" ? "Your previous reply did not contain a JSON object in a ```json block." : "VALIDATION ERRORS (fix every one):", kind === "no-json" ? "" : explainErrors(errors), "",
    "YOUR PREVIOUS REPLY (correct it; do not start from nothing, and keep what was right):", "```", prev ? prev.slice(0, 12000) : "(empty)", "```", "",
    "Answer again with the COMPLETE corrected report (every required field, not only the changed ones). Protection rules do not change: you cannot fix an error by weakening or hiding a protected path.", "",
    schemaText(task),
  ].join("\n");
}
