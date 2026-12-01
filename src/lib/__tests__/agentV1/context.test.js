import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { buildIndex, checkIndex, validateDomains, search, deps, testsFor, describeFile, loadDomains } from "../../../../infra/agent/lib/archIndex.mjs";
import { extractJson, validateInvestigation, renderInvestigation, investigationCoversTask, proposeTask } from "../../../../infra/agent/lib/investigation.mjs";
import { validateTask } from "../../../../infra/agent/lib/task.mjs";
import { tempRepo, G, REPO_ROOT, baseTask } from "./helpers.js";

const FILES = {
  "src/lib/thingModel.js": 'import { fmt } from "./fmt.js";\nexport const buildThing = (x) => fmt(x);\nexport default buildThing;\n',
  "src/lib/fmt.js": "export const fmt = (x) => String(x);\n",
  "src/lib/__tests__/thingModel.test.js": 'import { buildThing } from "../thingModel.js";\nit("x", () => expect(buildThing(1)).toBe("1"));\n',
  "src/components/things/ThingTab.jsx": 'import base44 from "@/api/base44Client";\nimport { buildThing } from "@/lib/thingModel";\nexport default function ThingTab() { const ok = canViewThing(); base44.entities.Thing.list(); supabase.rpc("do_the_thing"); return null; }\n',
  "src/api/base44Client.js": "export default {};\n",
  "src/AuthenticatedRoutes.jsx": 'import ThingTab from "@/components/things/ThingTab";\nexport const r = <Route path="/things" element={<ThingTab />} />;\n',
  "docs/THINGS.md": "# Things\n\n## How things work\n",
};
const mk = (extra = {}) => tempRepo({ ...FILES, ...extra });

describe("architecture index", () => {
  it("records imports, reverse imports, exports, database objects, permission gates, routes, tests, docs and protection", () => {
    const { dir } = mk(); const idx = buildIndex({ root: dir, domains: [] });
    const tab = idx.files["src/components/things/ThingTab.jsx"];
    expect(tab.imports).toEqual(expect.arrayContaining(["src/api/base44Client.js", "src/lib/thingModel.js"]));
    expect(tab.entities).toEqual(expect.arrayContaining(["entity:Thing", "rpc:do_the_thing"])); expect(tab.gates).toContain("canViewThing");
    expect(idx.files["src/lib/thingModel.js"].importedBy).toEqual(expect.arrayContaining(["src/components/things/ThingTab.jsx", "src/lib/__tests__/thingModel.test.js"]));
    expect(idx.files["src/lib/thingModel.js"].exports).toEqual(expect.arrayContaining(["buildThing", "default"]));
    expect(idx.tests["src/lib/thingModel.js"]).toEqual(["src/lib/__tests__/thingModel.test.js"]);
    expect(idx.routes).toEqual([{ path: "/things", component: "ThingTab", file: "src/AuthenticatedRoutes.jsx" }]);
    expect(idx.files["src/api/base44Client.js"].protected).toBe("oversight-control");
    expect(idx.docs[0]).toMatchObject({ path: "docs/THINGS.md", title: "Things" });
    expect(idx.tree_sha).toMatch(/^[0-9a-f]{40}$/);
  });
  it("search, deps and tests queries find the connected modules", () => {
    const { dir } = mk(); const idx = buildIndex({ root: dir, domains: [] });
    expect(search(idx, "thing model").files[0].path).toBe("src/lib/thingModel.js");
    expect(search(idx, "things").routes[0].component).toBe("ThingTab"); expect(search(idx, "do_the_thing").files[0].path).toContain("ThingTab");
    expect(deps(idx, "src/lib/fmt.js", 2).importedBy.map((d) => d.path)).toEqual(expect.arrayContaining(["src/lib/thingModel.js", "src/components/things/ThingTab.jsx"]));
    expect(testsFor(idx, "src/lib/fmt.js").viaImporters).toContain("src/lib/__tests__/thingModel.test.js");
    expect(describeFile(idx, "nope")).toBeNull();
  });
  it("STALE detection: a changed, added or removed file makes the index stale", () => {
    const { dir } = mk(); const idx = buildIndex({ root: dir, domains: [] });
    expect(checkIndex({ index: idx, root: dir }).fresh).toBe(true);
    fs.appendFileSync(path.join(dir, "src/lib/fmt.js"), "// edit\n"); G(dir, "add", "-A");
    expect(checkIndex({ index: idx, root: dir })).toMatchObject({ fresh: false, changed: ["src/lib/fmt.js"] });
    fs.writeFileSync(path.join(dir, "src/lib/new.js"), "export const n = 1;\n"); fs.rmSync(path.join(dir, "src/lib/thingModel.js")); G(dir, "add", "-A");
    const c = checkIndex({ index: idx, root: dir }); expect(c.added).toContain("src/lib/new.js"); expect(c.removed).toContain("src/lib/thingModel.js");
    expect(checkIndex({ index: null, root: dir }).fresh).toBe(false);
  });
  it("the curated domain map is checked against the code: dead globs, missing docs, uncovered files, bad shape", () => {
    const { dir } = mk(); const domains = [{ id: "things", description: "Thing feature code", globs: ["src/lib/thing*.js", "src/lib/fmt.js", "src/components/things/**", "src/AuthenticatedRoutes.jsx", "src/api/**"], docs: ["docs/THINGS.md"] }];
    expect(validateDomains({ index: buildIndex({ root: dir, domains }), domains, root: dir }).ok).toBe(true);
    const bad = [{ ...domains[0], globs: [...domains[0].globs, "src/gone/**"], docs: ["docs/MISSING.md"] }, { id: "BAD ID", description: "x", globs: [] }];
    const v = validateDomains({ index: buildIndex({ root: dir, domains: bad }), domains: bad, root: dir });
    expect(v.ok).toBe(false); expect(v.problems.join("\n")).toMatch(/dead.*src\/gone|doc not found|bad id|no globs/s);
    fs.mkdirSync(path.join(dir, "src/components/newarea"), { recursive: true }); fs.writeFileSync(path.join(dir, "src/components/newarea/X.jsx"), "export default 1;\n"); G(dir, "add", "-A");
    const v2 = validateDomains({ index: buildIndex({ root: dir, domains }), domains, root: dir });
    expect(v2.ok).toBe(false); expect(v2.uncovered).toContain("src/components/newarea/X.jsx");
  });
  it("this repository's own domain map matches its code (fails when a new area is added without a domain)", () => {
    const idx = buildIndex({ root: REPO_ROOT }); const v = validateDomains({ index: idx, domains: loadDomains(REPO_ROOT), root: REPO_ROOT });
    expect(v.problems).toEqual([]); expect(v.uncovered).toEqual([]);
    expect(Object.keys(idx.files).length).toBeGreaterThan(500);
    expect(describeFile(idx, "src/components/residents/TransportationTab.jsx").domainInfo.id).toBe("transportation");
    expect(search(idx, "transportation rides").files.some((f) => f.path === "src/components/residents/TransportationTab.jsx")).toBe(true);
  });
  it("the arch CLI reads the index, flags protection, and exits 3 when stale", () => {
    const { dir } = mk(); const env = { ...process.env, ARCH_ROOT: dir, ARCH_INDEX: path.join(dir, "..", `idx-${path.basename(dir)}.json`) };
    const cli = (...a) => { try { return { code: 0, out: execFileSync("node", [path.join(REPO_ROOT, "infra/agent/tools/arch.mjs"), ...a], { env, cwd: dir }).toString() }; } catch (e) { return { code: e.status, out: String(e.stdout) }; } };
    expect(cli("reindex").code).toBe(0); expect(cli("stale").code).toBe(0);
    expect(JSON.parse(cli("protected", "src/api/base44Client.js", "src/lib/fmt.js").out).map((x) => !!x.protected)).toEqual([true, false]);
    expect(cli("search", "thing model").out).toContain("src/lib/thingModel.js");
    fs.appendFileSync(path.join(dir, "src/lib/fmt.js"), "// x\n"); G(dir, "add", "-A");
    expect(cli("stale").code).toBe(3);
  });
});

describe("investigation report: the model proposes, the harness decides", () => {
  const setup = () => { const { dir, sha } = mk(); const index = buildIndex({ root: dir, domains: [] }); return { dir, sha, index }; };
  const task = baseTask({ allowed_paths: ["src/components/things/ThingTab.jsx", "src/lib/thingCsv.js", "src/lib/__tests__/thingCsv.test.js"], id: "thing-task", required_tests: ["src/lib/__tests__/thingCsv.test.js"] });
  const good = () => ({
    summary: "Add a CSV export to the Thing tab", understanding: "The Thing tab loads rows through base44.entities.Thing and renders them.", affected: [{ path: "src/components/things/ThingTab.jsx", reason: "add the button" }, { path: "src/lib/thingCsv.js", reason: "new model" }],
    related: [{ path: "src/lib/thingModel.js", reason: "shape of a row" }], db_dependencies: [{ kind: "entity", name: "Thing", note: "already loaded" }], permissions: [{ gate: "canViewThing", note: "unchanged" }],
    existing_tests: [{ path: "src/lib/__tests__/thingModel.test.js", covers: "model" }], new_tests_needed: [{ path: "src/lib/__tests__/thingCsv.test.js", description: "csv rows" }],
    proposed_allowed_paths: ["src/components/things/ThingTab.jsx", "src/lib/thingCsv.js", "src/lib/__tests__/thingCsv.test.js"], plan: ["write the model", "wire the button"], risks: ["none"],
  });
  const run = (raw, t = task, s = setup()) => validateInvestigation({ raw, task: t, index: s.index, root: s.dir, sourceSha: s.sha });

  it("accepts a sound report and adds facts the model did not supply", () => {
    const s = setup(); const v = run(good(), task, s);
    expect(v.errors).toEqual([]); expect(v.report.status).toBe("ready");
    expect(v.report.computed.dependents[0].path).toBe("src/components/things/ThingTab.jsx");
    expect(v.report.computed.index_fresh).toBe(true); expect(v.report.source_sha).toBe(s.sha);
  });
  it("a blocked file that must change forces elevated review, whatever the model claims", () => {
    const r = good(); r.affected.push({ path: "src/lib/computeNextInvoiceDate.js", reason: "needs a new call" }); r.needs_elevated_review = false;
    const v = run(r); expect(v.ok).toBe(true); expect(v.report.status).toBe("needs_elevated_review"); expect(v.report.computed.protected_hits[0]).toMatchObject({ path: "src/lib/computeNextInvoiceDate.js", rule: "billing-core" });
    expect(investigationCoversTask({ report: v.report, task, sourceSha: v.report.source_sha })).toMatchObject({ ok: false });
  });

  // Review tier behaves differently on purpose: the agent MAY write the file,
  // so it belongs in proposed_allowed_paths - but the report still goes to
  // elevated review, and the release gate still holds the result for a person.
  it("a review-tier file is written by the agent and still forces elevated review", () => {
    const r = good();
    r.affected.push({ path: "src/api/base44Client.js", reason: "needs a new call" });
    r.proposed_allowed_paths.push("src/api/base44Client.js");
    r.needs_elevated_review = false;
    const v = run(r);
    expect(v.ok, (v.errors || []).join("; ")).toBe(true);
    expect(v.report.status).toBe("needs_elevated_review");
    expect(v.report.computed.protected_hits.map((h) => h.rule)).toContain("oversight-control");
  });
  it("a model that asks for elevated review is honoured", () => {
    const r = good(); r.needs_elevated_review = true; r.elevated_reason = "needs a schema change";
    const v = run(r); expect(v.report.status).toBe("needs_elevated_review"); expect(v.report.elevated_reason).toContain("schema");
  });
  it.each([
    ["an invented related file", (r) => { r.related = [{ path: "src/lib/doesNotExist.js", reason: "x" }]; }], ["a path with traversal", (r) => { r.affected = [{ path: "../etc/passwd", reason: "x" }]; }],
    ["no new tests", (r) => { r.new_tests_needed = []; }], ["no plan", (r) => { r.plan = []; }], ["an over-broad allowed path", (r) => { r.proposed_allowed_paths = ["src/**"]; }],
    ["a blocked allowed path", (r) => { r.proposed_allowed_paths = ["src/lib/computeNextInvoiceDate.js"]; }], ["a non-test file as a test", (r) => { r.existing_tests = [{ path: "src/lib/fmt.js", covers: "x" }]; }],
    ["too many items", (r) => { r.risks = Array(40).fill("r"); }], ["a non-object", () => 7],
  ])("rejects %s", (_n, fn) => { const r = good(); const out = fn(r); expect(run(out === undefined ? r : out).ok).toBe(false); });
  it("strips control and bidi characters and truncates", () => {
    const r = good(); r.summary = "Add export\u0000‮ now" + "x".repeat(5000); const v = run(r);
    expect(v.report.summary).not.toMatch(/[\u0000‮]/); expect(v.report.summary.length).toBeLessThanOrEqual(1000);
  });
  it("ignores any 'computed' or 'status' the model tries to supply", () => {
    const r = good(); r.status = "ready"; r.computed = { protected_hits: [], index_fresh: true };
    r.affected.push({ path: "src/api/base44Client.js", reason: "x" });
    r.proposed_allowed_paths.push("src/api/base44Client.js"); // review tier: the agent writes it
    expect(run(r).report.status).toBe("needs_elevated_review");
  });
  it("a bug investigation needs a probable cause and a regression test", () => {
    const bug = baseTask({ type: "bugfix", id: "thing-bug", allowed_paths: ["src/lib/thingModel.js", "src/lib/__tests__/thingBug.test.js"], regression_test: "src/lib/__tests__/thingBug.test.js", required_tests: ["src/lib/__tests__/thingBug.test.js"], expected_failure: "expected null to be" });
    const r = good(); r.proposed_allowed_paths = ["src/lib/thingModel.js", "src/lib/__tests__/thingBug.test.js"]; r.new_tests_needed = [{ path: "src/lib/__tests__/thingBug.test.js", description: "reproduces" }]; r.affected = [{ path: "src/lib/thingModel.js", reason: "bug" }];
    expect(run(r, bug).ok).toBe(false);
    r.probable_cause = "fmt stringifies null as the text null instead of empty"; r.regression_test = "src/lib/__tests__/thingBug.test.js"; expect(run(r, bug).ok).toBe(false); r.expected_failure = "expected null to be";
    const v = run(r, bug); expect(v.errors).toEqual([]); expect(v.report.regression_test).toBe("src/lib/__tests__/thingBug.test.js");
  });
  it("extracts JSON from a fenced block or plain text, and nothing from prose", () => {
    expect(extractJson('Here:\n```json\n{"a":1}\n```\nthanks')).toEqual({ a: 1 }); expect(extractJson('{"a":2}')).toEqual({ a: 2 }); expect(extractJson("no json here")).toBeNull(); expect(extractJson("[1,2]")).toBeNull();
  });
  it("the rendered report escapes markdown and mentions", () => {
    const r = good(); r.summary = "Look [here](http://evil.example) @victim `x`"; const md = renderInvestigation(run(r).report);
    expect(md).not.toMatch(/\[here\]\(http/); expect(md).not.toMatch(/(^|[^\\])@victim/);
  });

  describe("the gate between investigation and implementation", () => {
    const ready = () => run(good()).report;
    it("passes only for the same task, type and commit, and may only narrow the report", () => {
      const rep = ready(); const t = baseTask({ id: "thing-task", allowed_paths: ["src/components/things/ThingTab.jsx", "src/lib/thingCsv.js", "src/lib/__tests__/thingCsv.test.js"], required_tests: ["src/lib/__tests__/thingCsv.test.js"] });
      expect(investigationCoversTask({ report: rep, task: t, sourceSha: rep.source_sha }).ok).toBe(true);
      expect(investigationCoversTask({ report: rep, task: t, sourceSha: "b".repeat(40) }).why.join()).toMatch(/different commit/);
      expect(investigationCoversTask({ report: rep, task: { ...t, id: "other-task" }, sourceSha: rep.source_sha }).ok).toBe(false);
      expect(investigationCoversTask({ report: rep, task: { ...t, type: "bugfix" }, sourceSha: rep.source_sha }).ok).toBe(false);
      expect(investigationCoversTask({ report: rep, task: { ...t, allowed_paths: [...t.allowed_paths, "src/lib/extra.js"] }, sourceSha: rep.source_sha }).why.join()).toMatch(/not supported/);
      expect(investigationCoversTask({ report: rep, task: { ...t, modifiable_tests: ["src/lib/__tests__/thingModel.test.js"] }, sourceSha: rep.source_sha }).ok).toBe(false);
      expect(investigationCoversTask({ report: null, task: t, sourceSha: "x" }).ok).toBe(false);
    });
    it("proposeTask yields a task that validates", () => {
      const rep = ready(); const p = proposeTask({ report: rep, title: "Thing export", goal: "Add the CSV export described by the investigation.", proven_when: "Button downloads the file." });
      expect(validateTask({ ...p, id: "thing-task" }).errors).toEqual([]);
    });
  });
});
