import { describe, it, expect } from "vitest";
import { evaluatePatch, protectedReason, ALWAYS_FORBIDDEN_ADDED, changeTier, reviewReason } from "../../../../infra/agent/lib/policy.mjs";
import { evaluateTestChanges, countAssertions, isTestFile } from "../../../../infra/agent/lib/testPolicy.mjs";
import { judgeChange } from "../../../../infra/agent/lib/judge.mjs";
import { tempRepo, G, baseTask } from "./helpers.js";
import fs from "node:fs";
import path from "node:path";

const f = (filename, over = {}) => ({ filename, status: "modified", mode: "100644", old_mode: "100644", added: 5, deleted: 0, binary: false, ...over });
const newTest = f("src/lib/__tests__/thing.test.js", { status: "added", old_mode: "000000" });
const NT = { "src/lib/__tests__/thing.test.js": { old: "", next: "it('n',()=>{expect(1).toBe(1)});" } };
const rules = (r) => r.violations.map((v) => v.rule);
const T = (over = {}) => baseTask({ allowed_paths: ["src/lib/thing.js", "src/lib/__tests__/thing.test.js", "src/lib/__tests__/old.test.js"], ...over });

describe("H1: protected paths cover money, finance, payroll, authorization and security code", () => {
  // Rewritten for the 2026-12-01 stop line. A folder's NAME no longer protects
  // anything: billing/, finance/, payroll/, collections/, bedlease/,
  // timesheets/, workforce/, communications/ and lawsuits/ hold ordinary
  // screens, and refusing them by directory is what blocked ordinary work.
  // What is still refused is code that drives resident billing, the agent's own
  // rules, secrets, and the controls that decide whether any of it applies.
  // BLOCKED: the agent may not change these at all.
  it.each([
    // code that drives resident billing
    ["src/components/billing/InvoiceList.jsx", "billing-core"], ["src/lib/computeNextInvoiceDate.js", "billing-core"],
    ["src/components/payer/PayerAliasFormDialog.jsx", "billing-core"],
    // the agent's own rules, and config that EXECUTES in CI before anyone reads it
    [".GitHub/workflows/a.yml", "hard-deny"], ["CLAUDE.md", "hard-deny"],
    ["Package.json", "hard-deny"], ["vite.config.js", "hard-deny"],
  ])("refuses %s (%s)", (p, rule) => { expect(protectedReason(p)?.rule).toBe(rule); });

  // REVIEW: the agent MAY implement these; the release gate holds them for a
  // person to merge. Before 2026-12-01 these stopped the work entirely, which
  // is what turned a ticket needing a permission change into a question.
  it.each([
    "src/lib/AuthContext.jsx", "src/lib/authorizationPolicy.js", "src/lib/financeAccess.js",
    "src/lib/facilityAccess.js", "src/lib/tabAccessConfig.js", "src/components/ProtectedRoute.jsx",
    "src/components/PayrollAccessGuard.jsx", "src/components/security/Gate.jsx",
    "src/contexts/Anything.jsx", "SRC/LIB/PERMISSIONS.JS", "public/sw.js",
  ])("lets the agent implement %s, and holds it for a person", (p) => {
    expect(protectedReason(p), p).toBeNull();
    expect(reviewReason(p)?.rule, p).toBe("oversight-control");
    expect(changeTier(p), p).toBe("review");
  });

  // These were refused before purely because of a word in the path. They are
  // screens, helpers and labels with no billing effect, and they are the
  // ordinary work the owner wanted unblocked.
  it.each([
    "src/components/billing/InvoiceTable.jsx", "src/components/finance/Report.jsx",
    "src/components/payroll/Run.jsx", "src/components/collections/Queue.jsx",
    "src/components/bedlease/Row.jsx", "src/components/communications/Inbox.jsx",
    "src/components/lawsuits/Case.jsx", "src/components/timesheets/Grid.jsx",
    "src/components/workforce/Pay.jsx", "src/hooks/useRoleLabelOverrides.js",
    "src/lib/financeUtils.js", "src/lib/bedLeaseLedger.js", "src/lib/collectionsAging.js",
    "src/lib/statementDisplay.js", "src/lib/mastercareThing.js",
  ])("allows %s, which only has a money-ish name", (p) => { expect(protectedReason(p), p).toBeNull(); });

  it("leaves ordinary UI code alone, including the pilot's files", () => {
    for (const p of ["src/components/residents/TransportationTab.jsx", "src/lib/transportRidesCsvModel.js", "src/lib/__tests__/transportRidesCsvModel.test.js", "src/components/transportation/RideCard.jsx"]) expect(protectedReason(p)).toBeNull();
  });
  it("evaluatePatch reports them with the right rule", () => {
    const r = evaluatePatch({ files: [f("src/components/billing/InvoiceList.jsx"), newTest], task: baseTask({ allowed_paths: ["src/components/billing/InvoiceList.jsx", "src/lib/__tests__/thing.test.js"] }) });
    expect(rules(r)).toContain("billing-core");
  });
});

describe("H2: existing tests cannot be weakened", () => {
  const ev = (files, contents, task = T()) => evaluateTestChanges({ files, task, contents: { ...NT, ...contents } });
  const edit = (name, over = {}) => f(name, over);
  it("editing an existing test needs the task to name it", () => {
    expect(ev([edit("src/lib/__tests__/old.test.js"), newTest], { "src/lib/__tests__/old.test.js": { old: "it('a',()=>{expect(1).toBe(1)})", next: "it('a',()=>{expect(1).toBe(1);expect(2).toBe(2)})" } }).map((x) => x.rule)).toContain("test-modification");
  });
  const ok = T({ modifiable_tests: ["src/lib/__tests__/old.test.js"] });
  const OLD = "it('a',()=>{expect(1).toBe(1);expect(2).toBe(2)});\nit('b',()=>{expect(3).toBe(3)});";
  const files = [edit("src/lib/__tests__/old.test.js"), newTest];
  it("allows a strengthening edit of a named test", () => {
    expect(ev(files, { "src/lib/__tests__/old.test.js": { old: OLD, next: OLD + "\nit('c',()=>{expect(4).toBe(4)});" } }, ok)).toEqual([]);
  });
  it.each([
    ["removing assertions", "it('a',()=>{expect(1).toBe(1)});\nit('b',()=>{expect(3).toBe(3)});"],
    ["removing a case", "it('a',()=>{expect(1).toBe(1);expect(2).toBe(2)});"],
    ["adding .skip", OLD + "\nit.skip('c',()=>{expect(4).toBe(4)});"],
    ["adding .only", OLD + "\nit.only('c',()=>{expect(4).toBe(4)});"],
    ["adding .todo", OLD + "\nit.todo('c');"],
    ["adding xit", OLD + "\nxit('c',()=>{expect(4).toBe(4)});"],
    ["adding vi.mock", "vi.mock('x');\n" + OLD + "\nit('c',()=>{expect(4).toBe(4)});"],
  ])("refuses %s", (_n, next) => {
    expect(ev(files, { "src/lib/__tests__/old.test.js": { old: OLD, next } }, ok).map((x) => x.rule)).toContain("test-weakened");
  });
  it("refuses deleting more than ten lines, and refuses when contents are unavailable", () => {
    expect(ev([edit("src/lib/__tests__/old.test.js", { deleted: 11 }), newTest], { "src/lib/__tests__/old.test.js": { old: OLD, next: OLD + "\nit('c',()=>{expect(4).toBe(4)});" } }, ok).map((x) => x.rule)).toContain("test-weakened");
    expect(ev(files, {}, ok).map((x) => x.rule)).toContain("test-modification");
  });
  it("protected guard tests are never editable or addable, even when named", () => {
    for (const p of ["src/lib/__tests__/agentV1/policy.test.js", "src/lib/__tests__/lockFourFunctions.test.js", "src/lib/__tests__/accountFieldsGuard.test.js", "supabase/functions/_shared/__tests__/x.test.ts", "src/lib/__tests__/threadAccess.test.js", "src/lib/__tests__/noCronTokenInSource.test.js"]) expect(protectedReason(p), p).not.toBeNull();
  });
  it("a patch must carry a new test", () => {
    expect(rules(evaluatePatch({ files: [f("src/lib/thing.js")], task: T() }))).toContain("no-new-test");
    expect(rules(evaluatePatch({ files: [f("src/lib/thing.js"), newTest], task: T(), testContents: NT }))).not.toContain("no-new-test");
  });
  it("counts assertions in common styles", () => { expect(countAssertions("expect(a).toBe(1); assert.equal(1,1); expect.soft(x)")).toBeGreaterThanOrEqual(2); expect(isTestFile("a/__tests__/b.js")).toBe(true); expect(isTestFile("a/b.test.jsx")).toBe(true); expect(isTestFile("a/b.js")).toBe(false); });
  it("bugfix: the declared regression test must be a NEW file in the patch", () => {
    const bug = T({ type: "bugfix", regression_test: "src/lib/__tests__/thing.test.js" });
    expect(rules(evaluatePatch({ files: [f("src/lib/thing.js"), f("src/lib/__tests__/other.test.js", { status: "added" })], task: bug, testContents: NT }))).toContain("no-regression-test");
    expect(rules(evaluatePatch({ files: [f("src/lib/thing.js"), newTest], task: bug, testContents: NT }))).not.toContain("no-regression-test");
  });
});

describe("H2 end-to-end through the shared judge (real git objects)", () => {
  const OLD_T = "import {it,expect} from 'vitest';\nit('a',()=>{expect(1).toBe(1)});\nit('b',()=>{expect(2).toBe(2)});\n";
  const mk = () => tempRepo({ "src/lib/thing.js": "export const t = 1;\n", "src/lib/__tests__/old.test.js": OLD_T });
  const judge = (dir, sha, task) => { G(dir, "add", "-A"); return judgeChange({ cwd: dir, base: sha, head: "INDEX", task }); };
  it("rejects a patch that deletes an assertion from an existing test", () => {
    const { dir, sha } = mk();
    fs.writeFileSync(path.join(dir, "src/lib/__tests__/old.test.js"), OLD_T.replace("expect(2).toBe(2)", "1"));
    fs.writeFileSync(path.join(dir, "src/lib/__tests__/thing.test.js"), "it('n',()=>{expect(1).toBe(1)});\n");
    const r = judge(dir, sha, T({ modifiable_tests: ["src/lib/__tests__/old.test.js"] }));
    expect(rules(r)).toContain("test-weakened");
  });
  it("accepts a patch that adds a test and strengthens a named one", () => {
    const { dir, sha } = mk();
    fs.writeFileSync(path.join(dir, "src/lib/__tests__/old.test.js"), OLD_T + "it('c',()=>{expect(3).toBe(3)});\n");
    fs.writeFileSync(path.join(dir, "src/lib/thing.js"), "export const t = 2;\n");
    fs.writeFileSync(path.join(dir, "src/lib/__tests__/thing.test.js"), "it('n',()=>{expect(1).toBe(1)});\n");
    expect(judge(dir, sha, T({ modifiable_tests: ["src/lib/__tests__/old.test.js"] })).ok).toBe(true);
  });
});

describe("content scan: obfuscation and exfiltration routes", () => {
  it.each([
    'globalThis["ev"+"al"]("1")', "navigator.sendBeacon(u, d)", "new WebSocket(u)", "new EventSource(u)", "new Image().src = u", "const m = await import(name)", "x.constructor('return 1')()",
    "document.cookie", "const k = process.env.KEY", "const k = import.meta.env.VITE_X", 'const f = "ev" + "al"', "new XMLHttpRequest()", "importScripts(u)",
  ])("refuses added line %s", (text) => {
    const r = evaluatePatch({ files: [f("src/lib/thing.js"), newTest], task: T(), added: { "src/lib/thing.js": [{ line: 1, text }] } });
    expect(rules(r)).toContain("forbidden-content");
  });
  it("still allows a literal lazy import and ordinary code", () => {
    const r = evaluatePatch({ files: [f("src/lib/thing.js"), newTest], task: T(), added: { "src/lib/thing.js": [{ line: 1, text: 'const P = lazy(() => import("./Page.jsx"));' }, { line: 2, text: "const total = rows.reduce((a, r) => a + r.n, 0);" }] } });
    expect(rules(r)).not.toContain("forbidden-content");
  });
  it("the always-forbidden list is not empty and every entry has a label", () => { expect(ALWAYS_FORBIDDEN_ADDED.length).toBeGreaterThan(15); for (const x of ALWAYS_FORBIDDEN_ADDED) expect(x.label).toBeTruthy(); });
});
