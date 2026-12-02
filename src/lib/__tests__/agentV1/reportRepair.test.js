import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { validateInvestigation } from "../../../../infra/agent/lib/investigation.mjs";
import { investigationPrompt, repairInvestigationPrompt, schemaText, explainErrors, EXAMPLE, TESTS_DIR_RULE } from "../../../../infra/agent/lib/reportSchema.mjs";
import { runInvestigation } from "../../../../infra/agent/agent-loop.mjs";
import { buildIndex } from "../../../../infra/agent/lib/archIndex.mjs";
import { validateTask } from "../../../../infra/agent/lib/task.mjs";
import { tempRepo, REPO_ROOT } from "./helpers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "rr-"));
const SHA = "a".repeat(40);

// ---- the REAL pilot task against a SNAPSHOT of the repository as it was BEFORE the task's change.
// These tests are about the report contract for a task whose files do not exist yet. They must therefore not read "the current checkout":
// once the agent (or a merged PR) has created src/lib/transportRidesCsvModel.js and its test, the checkout legitimately contains them, and a
// validator that is told "this is a NEW file" would rightly object. The fixture is a throw-away git repository holding the REAL contents of
// the few existing files the task touches or cites, and none of the files the task creates. (It is also independent of whether the checkout
// that runs the tests is a git repository at all.)
const pilot = validateTask(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "docs/agent/tasks/transportation-rides-csv-export.task.json"), "utf8"))).task;
const EXISTING_FILES = ["src/components/residents/TransportationTab.jsx", "src/lib/reportExporters.js", "src/api/base44Client.js", "src/lib/__tests__/lockFourFunctions.test.js"];
const CREATED_BY_TASK = [...pilot.required_tests, ...pilot.allowed_paths.filter((p) => !EXISTING_FILES.includes(p))];
let fixtureRepo; const fixture0 = () => (fixtureRepo ??= tempRepo(Object.fromEntries(EXISTING_FILES.map((f) => [f, fs.readFileSync(path.join(REPO_ROOT, f), "utf8")]))));
let realIndex; const index = () => (realIndex ??= buildIndex({ root: fixture0().dir }));
const GOOD = () => ({
  summary: "Add an Export CSV button to the Transportation tab built from the rides the tab already loaded.",
  understanding: "TransportationTab.jsx loads the resident's rides and renders them; a pure model can turn those rows into CSV text using exportCSV from reportExporters.",
  affected: [{ path: "src/components/residents/TransportationTab.jsx", reason: "add the button" }, { path: "src/lib/transportRidesCsvModel.js", reason: "NEW pure CSV model" }],
  related: [{ path: "src/lib/reportExporters.js", reason: "exportCSV helper" }], db_dependencies: [], permissions: [],
  existing_tests: [], new_tests_needed: [{ path: "src/lib/__tests__/transportRidesCsvModel.test.js", description: "columns, escaping, formula injection, Pacific time" }],
  proposed_allowed_paths: ["src/components/residents/TransportationTab.jsx", "src/lib/transportRidesCsvModel.js", "src/lib/__tests__/transportRidesCsvModel.test.js"],
  proposed_modifiable_tests: [], plan: ["write the model", "write the test", "wire the button"], risks: [], needs_elevated_review: false, elevated_reason: "",
});
const validate = (raw, task = pilot) => validateInvestigation({ raw, task, index: index(), root: fixture0().dir, sourceSha: SHA });

describe("the second live run's three failures, reproduced with the real task and a snapshot of the repository before the change", () => {
  it("the snapshot fixture holds none of the files the task creates, whatever the surrounding checkout contains", () => {
    for (const p of CREATED_BY_TASK) expect(fs.existsSync(path.join(fixture0().dir, p)), p).toBe(false);
    expect(CREATED_BY_TASK).toContain("src/lib/transportRidesCsvModel.js"); expect(Object.keys(index().files)).toEqual(expect.arrayContaining(EXISTING_FILES));
  });

  it("a correct report for the pilot task is accepted (so the contract is satisfiable)", () => { const v = validate(GOOD()); expect(v.errors).toEqual([]); expect(v.report.status).toBe("ready"); });

  it("ATTEMPT 0: a proposed 'modifiable test' that is a NEW file in a wrong directory is rejected, and the message now says exactly why and what to do", () => {
    const r = GOOD(); r.proposed_modifiable_tests = ["src/lib/tests/transportRidesCsvModel.test.js"];
    const v = validate(r); expect(v.ok).toBe(false);
    const e = v.errors.join("\n");
    expect(e).toContain('bad modifiable test "src/lib/tests/transportRidesCsvModel.test.js"');     // the original message is intact
    expect(e).toMatch(/does not exist in the repository/); expect(e).toMatch(/EXISTING test files/); expect(e).toMatch(/NEW test goes in new_tests_needed/); expect(e).toMatch(/src\/\*\*\/__tests__\//); expect(e).toMatch(/Use \[\]/);
  });
  it("... and the same wrong path as a NEW test is caught by the field that owns it, with the repository's test location", () => {
    const r = GOOD(); r.new_tests_needed = [{ path: "src/lib/tests/transportRidesCsvModel.test.js", description: "x" }]; r.proposed_allowed_paths[2] = "src/lib/tests/transportRidesCsvModel.test.js";
    const e = validate(r).errors.join("\n"); expect(e).toMatch(/new_tests_needed: src\/lib\/tests\/transportRidesCsvModel\.test\.js must be src\/\*\*\/__tests__\/\*\*\/\*\.test\.js/);
  });
  it("ATTEMPT 1: a report missing most fields produces the original messages, now with guidance", () => {
    const v = validate({ summary: "Add the CSV export to the Transportation tab." }); expect(v.ok).toBe(false); const e = v.errors.join("\n");
    for (const original of ["understanding missing", "affected must name at least one file", "new_tests_needed must name at least one test to write", "plan must have at least one step", "proposed_allowed_paths must be present", "proposed task shape: required_tests must list 1-3 test files"]) expect(e, original).toContain(original);
    const ex = explainErrors(v.errors); expect(ex).toMatch(/-> .*new_tests_needed: list 1-3 NEW test files/); expect(ex).toMatch(/-> the field is absent, not a string, or too short; send the complete report/);
  });
  it("ATTEMPT 2: items given as plain strings give 'bad path \"undefined\"' with the object shape spelled out", () => {
    const r = GOOD(); delete r.summary; r.affected = ["src/components/residents/TransportationTab.jsx"]; r.new_tests_needed = ["src/lib/__tests__/transportRidesCsvModel.test.js"];
    const v = validate(r); const e = v.errors.join("\n"); expect(v.ok).toBe(false);
    for (const original of ["summary missing", 'bad path "undefined"', "affected must name at least one file", "new_tests_needed must name at least one test to write", "proposed task shape: required_tests must list 1-3 test files"]) expect(e, original).toContain(original);
    expect(explainErrors(v.errors)).toMatch(/must be an OBJECT with a "path" string/);
  });
  it("new consistency checks the implementation gate would have failed on later are now repairable errors", () => {
    let r = GOOD(); r.new_tests_needed = [{ path: "src/lib/__tests__/somethingElse.test.js", description: "x" }]; r.proposed_allowed_paths[2] = "src/lib/__tests__/somethingElse.test.js";
    expect(validate(r).errors.join("\n")).toMatch(/does not include the approved required test src\/lib\/__tests__\/transportRidesCsvModel\.test\.js/);
    r = GOOD(); r.proposed_allowed_paths = [r.proposed_allowed_paths[0]]; expect(validate(r).errors.join("\n")).toMatch(/does not cover affected file src\/lib\/transportRidesCsvModel\.js[\s\S]*does not cover new test/);
  });
  it("PROTECTION IS NOT RELAXED: a protected file stays out of the allow-list, forces elevated review, and cannot be 'repaired' into approval", () => {
    // src/lib/transportRides.js is no longer protected (ride pricing feeds
    // transport payouts, not a resident's invoice), so the protected file here
    // is one with a real effect: the permission map.
    let r = GOOD(); r.affected.push({ path: "src/lib/computeNextInvoiceDate.js", reason: "needs a field" });
    let v = validate(r); expect(v.ok).toBe(true); expect(v.report.status).toBe("needs_elevated_review"); expect(v.report.computed.protected_hits[0]).toMatchObject({ path: "src/lib/computeNextInvoiceDate.js", rule: "billing-core" });
    r.proposed_allowed_paths.push("src/lib/computeNextInvoiceDate.js"); v = validate(r); expect(v.ok).toBe(false); expect(v.errors.join("\n")).toMatch(/proposed task shape: .*protected/);
    r = GOOD(); r.proposed_allowed_paths.push("src/components/billing/InvoiceList.jsx"); expect(validate(r).ok).toBe(false);
    r = GOOD(); r.proposed_modifiable_tests = ["src/lib/__tests__/lockFourFunctions.test.js"]; expect(validate(r).ok).toBe(false);
  });
  it("host-side validation still has no 'trust me' path: forged status/computed fields are ignored", () => {
    const r = GOOD(); r.status = "ready"; r.computed = { protected_hits: [] };
    // review tier: the agent may write it, so it is listed - and the status is
    // STILL forced to elevated review, whatever the model claims.
    r.affected.push({ path: "src/api/base44Client.js", reason: "x" });
    r.proposed_allowed_paths.push("src/api/base44Client.js");
    expect(validate(r).report.status).toBe("needs_elevated_review");
  });
});

describe("the model is given an explicit, correct schema", () => {
  it("the worked example in the prompt is a REAL passing report (the prompt cannot drift from the validator)", () => {
    const { dir, sha } = tempRepo(EXAMPLE.files); const t = validateTask({ schema_version: 1, id: EXAMPLE.task.id, type: EXAMPLE.task.type, title: "Widget CSV", goal: "Add a CSV export to the widget tab.", proven_when: "The button downloads a CSV file.", allowed_paths: EXAMPLE.task.allowed_paths, required_tests: EXAMPLE.task.required_tests, test_commands: ["npx vitest run"] });
    expect(t.errors).toEqual([]);
    const v = validateInvestigation({ raw: EXAMPLE.report, task: t.task, index: buildIndex({ root: dir, domains: [] }), root: dir, sourceSha: sha }); expect(v.errors).toEqual([]); expect(v.report.status).toBe("ready"); expect(v.report.computed.scope_gaps).toEqual([]);
  });
  it("every field the validator accepts is documented, with its type and limits; the task's real scope is injected", () => {
    const p = investigationPrompt(pilot);
    for (const f of Object.keys(EXAMPLE.report)) expect(p, f).toContain(`"${f}"`);
    for (const must of ["OBJECTS (not plain strings)", "EXISTING test files that need EDITING", "NEW test does NOT go here", TESTS_DIR_RULE, "Protected areas", "SELF-CHECK", "arch.mjs check-report", "WORKED EXAMPLE", "1-3 items"]) expect(p, must).toContain(must);
    for (const g of pilot.allowed_paths) expect(p).toContain(g); expect(p).toContain(pilot.required_tests[0]); expect(p).toContain(pilot.goal.slice(0, 60));
    expect(p).not.toContain("regression_test\": string");   // feature tasks are not asked for bug-fix fields
  });
  it("bug-fix tasks are additionally told about probable_cause, regression_test and expected_failure", () => {
    const bug = { ...pilot, type: "bugfix", regression_test: pilot.required_tests[0], expected_failure: "expected 'x' to be 'y'" }; const s = schemaText(bug);
    for (const f of ["probable_cause", "regression_test", "expected_failure"]) expect(s).toContain(f); expect(s).toContain("expected 'x' to be 'y'");
  });
  it("the schema never tells the model to bypass protection", () => {
    const p = investigationPrompt(pilot); expect(p).toMatch(/Do NOT put a protected file in proposed_allowed_paths/); expect(p).toMatch(/a person decides/); expect(p).not.toMatch(/ignore the (rules|restriction)|bypass/i);
  });
});

describe("validation failures are communicated back to the model on repair, with enough context to fix them", () => {
  const stub = (replies) => { const d = tmp(); fs.writeFileSync(path.join(d, "replies.json"), JSON.stringify(replies)); const f = path.join(d, "claude.mjs");
    fs.writeFileSync(f, `#!/usr/bin/env node
import fs from "node:fs"; import path from "node:path";
const d = ${JSON.stringify(d)}; const cf = path.join(d, "n"); const n = fs.existsSync(cf) ? Number(fs.readFileSync(cf, "utf8")) : 0; fs.writeFileSync(cf, String(n + 1));
const args = process.argv.slice(2); fs.appendFileSync(path.join(d, "prompts.log"), JSON.stringify(args.at(-1)) + "\\n");
const replies = JSON.parse(fs.readFileSync(path.join(d, "replies.json"), "utf8")); console.log(JSON.stringify({ result: replies[Math.min(n, replies.length - 1)], total_cost_usd: 0.05, is_error: false }));
`, { mode: 0o755 }); return { bin: f, prompts: () => fs.readFileSync(path.join(d, "prompts.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) }; };
  const fence = (o) => "```json\n" + JSON.stringify(o) + "\n```";
  const fixture = () => { const { dir, sha } = tempRepo(EXAMPLE.files); const task = validateTask({ schema_version: 1, id: EXAMPLE.task.id, type: "feature", title: "Widget CSV", goal: "Add a CSV export to the widget tab, using the rows it already loads.", proven_when: "The button downloads a CSV.", allowed_paths: EXAMPLE.task.allowed_paths, required_tests: EXAMPLE.task.required_tests, test_commands: ["npx vitest run"], max_budget_usd: 1 }).task;
    return { dir, sha, task, index: buildIndex({ root: dir, domains: [] }) }; };
  const run = (fx, replies, o = tmp()) => { const s = stub(replies); return runInvestigation({ task: fx.task, repoDir: fx.dir, outDir: o, index: fx.index, root: fx.dir, sourceSha: fx.sha, claudeBin: s.bin, env: { PATH: process.env.PATH, HOME: o } }).then((r) => ({ r, s, o })); };

  it("attempt 0 invalid (the live failure shape) -> attempt 1 receives the goal, the errors WITH guidance, its own previous report, and the full schema -> passes", async () => {
    const fx = fixture(); const bad = JSON.parse(JSON.stringify(EXAMPLE.report)); bad.proposed_modifiable_tests = ["src/lib/tests/widgetCsv.test.js"];
    const { r, s, o } = await run(fx, [fence(bad), fence(EXAMPLE.report)]);
    expect(r).toMatchObject({ status: "passed", attempts: 2 });
    const [p0, p1] = s.prompts(); expect(p0).toContain("REPORT FORMAT"); expect(p0).toContain(fx.task.goal);
    expect(p1).toContain("NEW conversation"); expect(p1).toContain(fx.task.goal); expect(p1).toContain('bad modifiable test "src/lib/tests/widgetCsv.test.js"'); expect(p1).toContain("EXISTING test files"); expect(p1).toContain("YOUR PREVIOUS REPLY"); expect(p1).toContain("src/lib/tests/widgetCsv.test.js");
    expect(p1).toContain("REPORT FORMAT"); expect(p1).toContain("COMPLETE corrected report"); expect(p1).toContain(fx.task.required_tests[0]);
    const ledger = JSON.parse(fs.readFileSync(path.join(o, "repair-ledger.json"), "utf8")); expect(ledger[0].stage).toBe("invalid"); expect(ledger[0].errors.join()).toContain("bad modifiable test"); expect(ledger[1].stage).toBe("valid");
  });
  it("the THREE live failure shapes in a row, each repaired with context; the run fails only after all attempts, and the ledger keeps every error list", async () => {
    const fx = fixture(); const a0 = JSON.parse(JSON.stringify(EXAMPLE.report)); a0.proposed_modifiable_tests = ["src/lib/tests/widgetCsv.test.js"];
    const a1 = { summary: "Add the CSV export to the widget tab." };
    const a2 = JSON.parse(JSON.stringify(EXAMPLE.report)); delete a2.summary; a2.affected = ["src/components/widgets/WidgetTab.jsx"]; a2.new_tests_needed = ["src/lib/__tests__/widgetCsv.test.js"];
    const { r, s, o } = await run(fx, [fence(a0), fence(a1), fence(a2)]);
    expect(r).toMatchObject({ status: "failed", reason: "report failed validation", attempts: 3 });
    const ledger = JSON.parse(fs.readFileSync(path.join(o, "repair-ledger.json"), "utf8")); expect(ledger.map((l) => l.stage)).toEqual(["invalid", "invalid", "invalid"]);
    expect(ledger[0].errors.join()).toContain("bad modifiable test"); expect(ledger[1].errors.join()).toContain("understanding missing"); expect(ledger[2].errors.join()).toContain('bad path "undefined"');
    const ps = s.prompts(); expect(ps[1]).toContain("bad modifiable test"); expect(ps[2]).toContain("understanding missing"); expect(ps[2]).toContain("Add the CSV export to the widget tab."); expect(ps[2]).toContain("YOUR PREVIOUS REPLY");   // each repair sees the PREVIOUS attempt's report and errors
    expect(fs.existsSync(path.join(o, "investigation-raw.json"))).toBe(false);   // nothing invalid is ever exported
  });
  it("a reply with no JSON is repaired with the schema and the previous text, not a bare sentence", async () => {
    const fx = fixture(); const { r, s } = await run(fx, ["I looked at the code and it seems straightforward.", fence(EXAMPLE.report)]);
    expect(r.status).toBe("passed"); const p1 = s.prompts()[1]; expect(p1).toContain("did not contain a JSON object"); expect(p1).toContain("it seems straightforward"); expect(p1).toContain("REPORT FORMAT");
  });
  it("repair cannot weaken protection: a corrected report that lists a protected file is still sent to elevated review, never ready", async () => {
    const fx = fixture(); const bad = JSON.parse(JSON.stringify(EXAMPLE.report)); bad.proposed_modifiable_tests = ["nope.test.js"];
    const fixed = JSON.parse(JSON.stringify(EXAMPLE.report)); fixed.affected.push({ path: "src/lib/computeNextInvoiceDate.js", reason: "needs a field" });
    const { r, o } = await run(fx, [fence(bad), fence(fixed)]); expect(r.status).toBe("passed");   // structurally valid
    const raw = JSON.parse(fs.readFileSync(path.join(o, "investigation-raw.json"), "utf8")); const host = validateInvestigation({ raw, task: fx.task, index: fx.index, root: fx.dir, sourceSha: fx.sha });
    expect(host.report.status).toBe("needs_elevated_review");
  });
});

describe("the in-sandbox self-check tool uses the same validator", () => {
  const cli = (fx, input) => { const env = { ...process.env, ARCH_ROOT: fx.dir, ARCH_INDEX: path.join(fx.dir, "..", `idx-${path.basename(fx.dir)}.json`), ARCH_TASK: fx.taskFile };
    spawnSync("node", [path.join(REPO_ROOT, "infra/agent/tools/arch.mjs"), "reindex"], { env, cwd: fx.dir });
    return spawnSync("node", [path.join(REPO_ROOT, "infra/agent/tools/arch.mjs"), "check-report"], { env, cwd: fx.dir, input, encoding: "utf8" }); };
  const fx = () => { const { dir, sha } = tempRepo(EXAMPLE.files); const taskFile = path.join(tmp(), "task.json"); fs.writeFileSync(taskFile, JSON.stringify({ schema_version: 1, id: EXAMPLE.task.id, type: "feature", title: "Widget CSV", goal: "Add a CSV export to the widget tab.", proven_when: "The button downloads a CSV.", allowed_paths: EXAMPLE.task.allowed_paths, required_tests: EXAMPLE.task.required_tests, test_commands: ["npx vitest run"] })); return { dir, sha, taskFile }; };
  it("prints OK for a valid report, the errors with guidance for an invalid one, and does not call a protected change 'OK'", () => {
    const f = fx(); const ok = cli(f, JSON.stringify(EXAMPLE.report)); expect(ok.status).toBe(0); expect(ok.stdout.trim()).toBe("OK");
    const bad = JSON.parse(JSON.stringify(EXAMPLE.report)); bad.proposed_modifiable_tests = ["src/lib/tests/widgetCsv.test.js"]; const r = cli(f, "```json\n" + JSON.stringify(bad) + "\n```");
    expect(r.status).toBe(1); expect(r.stdout).toContain("ERRORS"); expect(r.stdout).toContain("bad modifiable test"); expect(r.stdout).toMatch(/NEW test goes in new_tests_needed/);
    const prot = JSON.parse(JSON.stringify(EXAMPLE.report));
    prot.affected.push({ path: "src/api/base44Client.js", reason: "x" });
    prot.proposed_allowed_paths.push("src/api/base44Client.js");
    const p = cli(f, JSON.stringify(prot)); expect(p.status).toBe(3); expect(p.stdout).toMatch(/needs_elevated_review/); expect(p.stdout.trim()).not.toBe("OK");
    expect(cli(f, "not json").status).toBe(1);
  });
  it("is read-only: it writes nothing into the repository", () => {
    const f = fx(); const before = spawnSync("git", ["status", "--porcelain"], { cwd: f.dir, encoding: "utf8" }).stdout; cli(f, JSON.stringify(EXAMPLE.report)); expect(spawnSync("git", ["status", "--porcelain"], { cwd: f.dir, encoding: "utf8" }).stdout).toBe(before);
  });
  it("the prompt tells the model the tool exists and the system prompt for investigation mentions it", () => {
    expect(fs.readFileSync(path.join(REPO_ROOT, "infra/agent/prompt-investigate.md"), "utf8")).toMatch(/check-report/);
  });
});
