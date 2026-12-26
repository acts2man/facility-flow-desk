// Changed-file acquisition for the protected-path gate. This is the I/O half; the pure
// classification half is scripts/lib/protectedPaths.mjs.
//
// WHY THIS EXISTS. The first gate read `GET /pulls/{n}/files`, which (a) silently stops at 3,000
// files, so padding a PR hid protected files past the cap, and (b) returns names as JSON that the
// rest of the code then matched with a glob whose `**` did not cross a newline. This module asks
// git instead: `git diff --raw -z` is NUL-delimited (a newline in a file name is just a character),
// has no file-count cap, and reports file modes (symlink / submodule).
//
// SAFETY. Everything is argv-based (execFileSync, never a shell). Nothing from the pull request is
// checked out, built or executed: the head commit's objects are fetched as data and diffed. Diff
// drivers, text conversion and external diff are disabled. Any failure returns "cannot scan"
// (patch: null) or throws, and the callers treat that as BLOCKING (fail closed).
import { execFileSync } from "node:child_process";

const MAX_PATCH_BYTES = 8 * 1024 * 1024;

/** Run git with argv (no shell). Returns a Buffer. */
export function git(args, { cwd, maxBuffer = 512 * 1024 * 1024 } = {}) {
  return execFileSync("git", ["-c", "core.quotepath=off", "-c", "diff.external=", "-c", "core.fsmonitor=false", ...args], { cwd, maxBuffer, stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * Parse the output of `git diff --raw -z --no-renames` (a Buffer or string).
 * Records are `:<oldmode> <newmode> <oldsha> <newsha> <status>\0<path>\0`. The meta/path
 * alternation is walked positionally, so a path may contain anything except NUL.
 * With --no-renames a rename shows up as a delete of the old path plus an add of the new one,
 * which is what the gate wants (both paths count).
 */
export function parseRawZ(out) {
  const text = Buffer.isBuffer(out) ? out.toString("utf8") : String(out);
  const parts = text.split("\0");
  if (parts.length && parts[parts.length - 1] === "") parts.pop();
  if (parts.length % 2 !== 0) throw new Error("malformed git diff --raw -z output (odd token count)");
  const files = [];
  for (let i = 0; i < parts.length; i += 2) {
    const m = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])\d*$/.exec(parts[i]);
    if (!m) throw new Error(`malformed git diff --raw -z record: ${JSON.stringify(parts[i])}`);
    files.push({ old_mode: m[1], mode: m[2], gitStatus: m[3], filename: parts[i + 1], status: m[3] === "D" ? "removed" : m[3] === "A" ? "added" : "modified" });
  }
  return files;
}

/**
 * Sanity net against truncation. GitHub's `changed_files` counts a rename once; git with
 * --no-renames lists it twice, so git's list can be longer but never shorter. Shorter = broken.
 */
export function assertComplete(files, githubChangedFiles) {
  if (Number.isInteger(githubChangedFiles) && files.length < githubChangedFiles) {
    throw new Error(`changed-file list incomplete: git lists ${files.length}, GitHub reports ${githubChangedFiles}`);
  }
  return files;
}

/** Added text for one path between two commits (literal pathspec). null = cannot scan (fail closed). */
export function addedPatch({ cwd, from, to, path }) {
  try {
    const out = git(["diff", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", from, to, "--", `:(literal)${path}`], { cwd, maxBuffer: MAX_PATCH_BYTES });
    const s = out.toString("utf8");
    if (/^Binary files |^GIT binary patch/m.test(s)) return null;
    return s;
  } catch {
    return null;
  }
}

/**
 * Files changed between merge-base(base, head) and head, plus a unified patch for every file a
 * content rule could apply to (so reading blobs is limited to migrations / SQL).
 * `needsPatch(path)` decides which files get a patch.
 */
export function changedFiles({ cwd, base, head, needsPatch = () => false }) {
  const mb = git(["merge-base", base, head], { cwd }).toString("utf8").trim();
  const raw = git(["diff", "--raw", "-z", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--full-index", mb, head], { cwd });
  const files = parseRawZ(raw);
  for (const f of files) {
    if (f.status !== "removed" && needsPatch(f.filename)) f.patch = addedPatch({ cwd, from: mb, to: head, path: f.filename });
  }
  return { mergeBase: mb, files };
}
