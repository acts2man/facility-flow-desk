// Proof that the task's REQUIRED tests actually ran. Pure. Evidence comes from the trusted reporter (nonce-checked) and is judged here
// against what the test file DECLARES, so none of these is accepted as proof: file existence, assertion counts, a green unrelated suite,
// or a reporter line printed by test code.
import path from "node:path";

/** Titles of statically declared test cases: it('x'), test.only("y"), it.each(...)('z'). */
export function declaredTitles(text) {
  const out = [];
  const re = /(?:^|[^.\w$])(?:it|test)(?:\.\w+)*(?:\.each\s*\([^)]*\))?\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
  const t = String(text ?? "").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  for (const m of t.matchAll(re)) { if (/[%$]/.test(m[2])) continue; out.push(m[2].replace(/\\(['"`\\])/g, "$1")); }   // templated / each-style titles cannot be matched by name
  return out;
}
/** True when the file declares cases whose names are only known at run time (it.each, %s, ${}). */
export const hasDynamicCases = (text) => /\.each\s*[(`]|(?:it|test)\s*\(\s*(?:`[^`]*\$\{|['"][^'"]*%[sdifjoOp#])/.test(String(text ?? ""));

/** The EVIDENCE:<nonce>:<base64> line. Only the exact nonce is believed; the LAST matching line wins. */
export function parseEvidence(stdout, nonce) {
  if (!nonce || nonce.length < 16) return null;
  const prefix = `EVIDENCE:${nonce}:`;
  const line = String(stdout ?? "").split("\n").reverse().find((l) => l.startsWith(prefix));
  if (!line) return null;
  try { const d = JSON.parse(Buffer.from(line.slice(prefix.length).trim(), "base64").toString("utf8")); return d?.v === 1 && Array.isArray(d.files) ? d : null; } catch { return null; }
}

const same = (a, b) => path.posix.normalize(a.replace(/\\/g, "/")).endsWith("/" + path.posix.normalize(b)) || path.posix.normalize(a) === path.posix.normalize(b);
const endsWithTitle = (full, title) => full === title || full.endsWith(" > " + title);

function fileEvidence(evidence, file) {
  const matches = evidence.files.filter((f) => same(f.file, file));
  return matches.length === 1 ? matches[0] : null;
}

/** FEATURE (and the "fixed" half of a bug fix): the file ran, every declared case ran and passed, nothing skipped, nothing failed. */
export function evaluatePassed({ evidence, file, text }) {
  const why = [];
  if (!evidence) return { ok: false, why: ["no trusted evidence line"] };
  const fe = fileEvidence(evidence, file);
  if (!fe) return { ok: false, why: [`the required test file did not run: ${file}`] };
  if (fe.state !== "pass" || fe.setupError) why.push("the file did not finish in a passing state");
  const titles = declaredTitles(text);
  const dynamic = hasDynamicCases(text);
  if (titles.length < 1 && !dynamic) why.push("the file declares no test case");
  const passed = fe.tests.filter((t) => t.state === "passed");
  for (const t of fe.tests) if (t.state !== "passed") why.push(`a test is ${t.state}: ${t.name.slice(0, 80)}`);
  for (const title of titles) if (!passed.some((t) => endsWithTitle(t.name, title))) why.push(`declared case did not run and pass: ${title.slice(0, 80)}`);
  if (passed.length < titles.length || passed.length < 1 || (dynamic && passed.length < 1)) why.push("fewer tests passed than the file declares");
  if (evidence.unhandled) why.push("unhandled errors during the run");
  return { ok: why.length === 0, why: why.slice(0, 6), passed: passed.length, declared: titles.length, names: passed.map((t) => t.name) };
}

/**
 * BUG FIX, original code: the required test ran, at least one case FAILED with an assertion error whose message contains the task's
 * expected_failure text (so it fails for the described defect, not for an import error, a type error or an existence check).
 */
export function evaluateRed({ evidence, file, expectedFailure }) {
  const why = [];
  if (!evidence) return { ok: false, why: ["no trusted evidence line"] };
  const fe = fileEvidence(evidence, file);
  if (!fe) return { ok: false, why: [`the regression test did not run: ${file}`] };
  const failed = fe.tests.filter((t) => t.state === "failed");
  if (!failed.length) why.push("no test case failed on the original code");
  const needle = String(expectedFailure ?? "").toLowerCase();
  // only a genuine assertion failure counts: the error NAME must be AssertionError (chai/vitest), not just a message that says "expected"
  const assertion = failed.filter((t) => t.errors.some((e) => e?.name === "AssertionError"));
  if (failed.length && !assertion.length) why.push("the failure is not an assertion failure (import, type or setup error)");
  const matching = assertion.filter((t) => t.errors.some((e) => needle && `${e.message}`.toLowerCase().includes(needle)));
  if (assertion.length && !matching.length) why.push("the assertion failed, but not for the expected defect (expected_failure text not found in the failure message)");
  if (fe.setupError) why.push("file-level error");
  return { ok: why.length === 0, why, failedNames: matching.map((t) => t.name) };
}

/** BUG FIX, fixed code: every case that failed in the red run now passes, and the file passes as a whole. */
export function evaluateGreen({ evidence, file, text, redNames }) {
  const base = evaluatePassed({ evidence, file, text });
  if (!base.ok) return base;
  const missing = (redNames ?? []).filter((n) => !base.names.includes(n));
  return missing.length ? { ok: false, why: [`cases that failed on the original code do not pass now: ${missing.slice(0, 3).join("; ").slice(0, 160)}`] } : base;
}
