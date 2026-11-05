// Changed-file acquisition from git. NUL-delimited (a newline in a file name is just a character), no file-count cap,
// file modes reported (symlink / submodule / exec bit), binary files detected, argv-only (never a shell), hooks and diff
// drivers disabled. Nothing from the patch is executed.

import { execFileSync } from "node:child_process";
import { gitSafeEnv } from "./gitEnv.mjs";

const SAFE = ["-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "diff.external=", "-c", "core.attributesFile=/dev/null"];

export function git(args, { cwd, input, maxBuffer = 512 * 1024 * 1024 } = {}) {
  return execFileSync("git", [...SAFE, ...args], { cwd, input, maxBuffer, env: gitSafeEnv(), stdio: ["pipe", "pipe", "pipe"] });
}

/** Parse `git diff --raw -z --no-renames`. A rename shows as delete + add, so both paths are judged. */
export function parseRawZ(out) {
  const text = Buffer.isBuffer(out) ? out.toString("utf8") : String(out);
  const parts = text.split("\0");
  if (parts.length && parts[parts.length - 1] === "") parts.pop();
  if (parts.length % 2 !== 0) throw new Error("malformed git diff --raw -z output (odd token count)");
  const files = [];
  for (let i = 0; i < parts.length; i += 2) {
    const m = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])\d*$/.exec(parts[i]);
    if (!m) throw new Error(`malformed git diff --raw -z record: ${JSON.stringify(parts[i])}`);
    const s = m[3];
    files.push({ old_mode: m[1], mode: m[2], gitStatus: s, filename: parts[i + 1], status: s === "D" ? "removed" : s === "A" ? "added" : "modified" });
  }
  return files;
}

/** Parse `git diff --numstat -z --no-renames`: "added<TAB>deleted<TAB>path\0", binary files are "-<TAB>-<TAB>path". */
export function parseNumstatZ(out) {
  const text = Buffer.isBuffer(out) ? out.toString("utf8") : String(out);
  const map = new Map();
  for (const rec of text.split("\0")) {
    if (!rec) continue;
    const m = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(rec);
    if (!m) throw new Error(`malformed git diff --numstat -z record: ${JSON.stringify(rec.slice(0, 80))}`);
    map.set(m[3], { binary: m[1] === "-", added: m[1] === "-" ? 0 : Number(m[1]), deleted: m[2] === "-" ? 0 : Number(m[2]) });
  }
  return map;
}

/** Everything the policy needs about the change between `base` and `head` (a commit, or "INDEX" for the staged tree). */
export function changedFiles({ cwd, base, head = "HEAD" }) {
  const target = head === "INDEX" ? ["--cached", base] : [base, head];
  const common = ["--ignore-submodules=none", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--full-index"];
  const raw = parseRawZ(git(["diff", "--raw", "-z", ...common, ...target], { cwd }));
  const num = parseNumstatZ(git(["diff", "--numstat", "-z", "--ignore-submodules=none", "--no-renames", "--no-ext-diff", "--no-textconv", ...target], { cwd }));
  return raw.map((f) => ({ ...f, ...(num.get(f.filename) ?? { binary: false, added: 0, deleted: 0 }) }));
}

/** Added lines per file ({ line, text }), for the content scan. Binary or unreadable diffs return null (= refuse). */
export function addedLinesByFile({ cwd, base, head = "HEAD", files }) {
  const target = head === "INDEX" ? ["--cached", base] : [base, head];
  const out = {};
  for (const f of files) {
    if (f.status === "removed" || f.binary) continue;
    let diff;
    try {
      diff = git(["diff", "-U0", "--ignore-submodules=none", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", ...target, "--", `:(literal)${f.filename}`], { cwd, maxBuffer: 16 * 1024 * 1024 }).toString("utf8");
    } catch { return null; }
    const lines = [];
    let n = 0;
    for (const l of diff.split("\n")) {
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
      if (h) { n = Number(h[1]); continue; }
      if (l.startsWith("+") && !l.startsWith("+++")) { lines.push({ line: n, text: l.slice(1) }); n++; }
    }
    out[f.filename] = lines;
  }
  return out;
}

/** Text of `path` at `rev` ("INDEX" = the staged version, otherwise a commit or tree). null when it does not exist or is not text. */
export function blobText({ cwd, rev, path }) {
  const spec = rev === "INDEX" ? `:${path}` : `${rev}:${path}`;
  try { const b = git(["cat-file", "blob", spec], { cwd, maxBuffer: 16 * 1024 * 1024 }); return b.includes(0) ? null : b.toString("utf8"); } catch { return null; }
}
