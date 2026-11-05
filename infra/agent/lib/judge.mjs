// The single judgement used by BOTH the in-container loop (feedback) and the trusted publisher (the verdict that counts).
// It reads the change from git objects (base vs head, head = commit, tree or "INDEX"), never from patch text.

import { changedFiles, addedLinesByFile, blobText } from "./changeSet.mjs";
import { evaluatePatch } from "./policy.mjs";
import { isTestFile } from "./testPolicy.mjs";

export function judgeChange({ cwd, base, head = "INDEX", task }) {
  const files = changedFiles({ cwd, base, head });
  const added = addedLinesByFile({ cwd, base, head, files });
  if (added === null) return { ok: false, files, totals: { files: files.length, added: 0 }, violations: [{ rule: "unreadable", file: '""', why: "a diff could not be read" }] };
  const testContents = {};
  for (const f of files) {
    if (!isTestFile(f.filename) || f.status === "removed") continue;
    testContents[f.filename] = { old: f.status === "added" ? "" : blobText({ cwd, rev: base, path: f.filename }), next: blobText({ cwd, rev: head, path: f.filename }) };
  }
  return { ...evaluatePatch({ files, task, added, testContents }), files };
}
