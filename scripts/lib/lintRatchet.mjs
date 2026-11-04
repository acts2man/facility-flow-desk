// Lint ratchet: the repo has pre-existing ESLint errors (260 `unused-imports/no-unused-imports`
// in 121 files on 2026-11-04). Failing CI on all of them would block every PR, and
// "fixing" them in bulk is a large unrelated diff across protected files. The ratchet
// freezes today's per-file error counts in scripts/eslint-baseline.json and fails only on
// NEW errors: a file whose count rises, or an error in a file that had none. Counts may
// only go down; run `node scripts/lint-ratchet.mjs --update` to lower the baseline.

/** ESLint JSON results -> { "src/x.jsx": 2, ... } (severity-2 errors only, repo-relative). */
export function countErrors(results, root) {
  const out = {};
  const prefix = root.replace(/\\/g, "/").replace(/\/?$/, "/");
  for (const r of results) {
    if (!r.errorCount) continue;
    const errs = r.messages.filter((m) => m.severity === 2).length;
    if (!errs) continue;
    out[r.filePath.replace(/\\/g, "/").replace(prefix, "")] = errs;
  }
  return out;
}

export function compare(baseline, current) {
  const regressions = [];
  const improvements = [];
  for (const [file, now] of Object.entries(current)) {
    const was = baseline[file] || 0;
    if (now > was) regressions.push({ file, was, now });
  }
  for (const [file, was] of Object.entries(baseline)) {
    const now = current[file] || 0;
    if (now < was) improvements.push({ file, was, now });
  }
  return { regressions, improvements };
}

export const total = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);
