// Rules for changes to test files. Pure. Used by the policy (and therefore by the in-container loop AND the trusted publisher).
//
// A task may ADD tests freely inside its allowed paths. It may EDIT an existing test only if the task lists that exact path in
// `modifiable_tests`, and then only in a way that cannot weaken it: no fewer assertions, no fewer test cases, no skipped / only /
// todo markers added, and almost nothing deleted. A patch must also carry a real regression test.

export const MAX_TEST_LINES_DELETED = 10;

export const isTestFile = (p) => /(^|\/)__tests__\//.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p);

const ASSERT_RE = /\.\s*(to[A-Z]\w*|resolves|rejects)\b|\bassert\s*\.\s*\w+\s*\(|\bt\.(is|true|false|deepEqual|throws)\s*\(/g;
const CASE_RE = /(^|[^.\w])(it|test)(\.each\([^)]*\))?\s*\(/g;
const WEAKEN_RE = /\bvi\.spyOn\s*\(|\b(it|test)\.runIf\b|\bif\s*\(\s*(false|0)\s*\)|\b(it|test|describe)\.(skip|only|todo|fails|concurrent\.skip)\b|\b(xit|xdescribe|xtest|fit|fdescribe)\s*\(|\bvi\.(mock|doMock)\s*\(|\.skipIf\b/;

const stripComments = (t) => String(t ?? "").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
export const countAssertions = (text) => (stripComments(text).match(ASSERT_RE) ?? []).length;
export const countCases = (text) => (stripComments(text).match(CASE_RE) ?? []).length;
export const isTestCaseFile = (p) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p);

/**
 * @param files     changed files [{ filename, status, added, deleted }]
 * @param task      validated task (modifiable_tests, regression_test, type, require_new_test)
 * @param contents  { [path]: { old: string|null, next: string } } for every changed test file (null = unavailable -> refuse)
 * @returns [{ rule, file, why }]
 */
export function evaluateTestChanges({ files, task, contents }) {
  const out = [];
  const add = (rule, file, why) => out.push({ rule, file: JSON.stringify(String(file)), why });
  if (!Array.isArray(files)) return out;
  const modifiable = new Set(task.modifiable_tests ?? []);
  const tests = files.filter((f) => isTestFile(f.filename) && f.status !== "removed");
  let strengthened = 0, added = 0;

  for (const f of tests) {
    const c = contents?.[f.filename];
    if (f.status === "added") {
      // an added test only counts if it really contains a test case with an assertion (an empty file does not satisfy "needs a test")
      const c0 = contents?.[f.filename];
      if (!isTestCaseFile(f.filename)) continue;
      if (!c0 || typeof c0.next !== "string") { add("empty-test", f.filename, "added test contents unavailable"); continue; }
      if (countCases(c0.next) < 1 || countAssertions(c0.next) < 1) { add("empty-test", f.filename, "an added test must contain at least one test case with an assertion"); continue; }
      added++; continue;
    }
    // existing test edited
    if (!modifiable.has(f.filename)) { add("test-modification", f.filename, "editing an existing test needs the task to list it in modifiable_tests"); continue; }
    if (!c || typeof c.next !== "string" || typeof c.old !== "string") { add("test-modification", f.filename, "test contents unavailable to validate the edit"); continue; }
    if (f.deleted > MAX_TEST_LINES_DELETED) add("test-weakened", f.filename, `${f.deleted} lines deleted from an existing test (limit ${MAX_TEST_LINES_DELETED})`);
    const a0 = countAssertions(c.old), a1 = countAssertions(c.next);
    if (a1 < a0) add("test-weakened", f.filename, `assertions dropped ${a0} -> ${a1}`);
    if (countCases(c.next) < countCases(c.old)) add("test-weakened", f.filename, "test cases removed");
    const had = WEAKEN_RE.test(c.old);
    if (!had && WEAKEN_RE.test(c.next)) add("test-weakened", f.filename, "skip/only/todo/mock marker added to an existing test");
    if (a1 > a0 && countCases(c.next) > countCases(c.old)) strengthened++;
  }

  for (const rt of task.required_tests ?? []) {
    const rf = files.find((x) => x.filename === rt);
    if (!rf || rf.status !== "added") add("required-test-missing", rt, "the task's required test must be a NEW file in the patch");
  }
  if (task.require_new_test !== false && added + strengthened === 0) add("no-new-test", "", "the patch adds no new test (or strengthens none): every change must come with a regression test");
  if (task.type === "bugfix" && task.regression_test) {
    const f = files.find((x) => x.filename === task.regression_test);
    if (!f || f.status === "removed") add("no-regression-test", task.regression_test, "a bug fix must contain its declared regression test");
    else if (f.status !== "added" && !modifiable.has(f.filename)) add("no-regression-test", task.regression_test, "the regression test must be a NEW file");
  }
  return out;
}
