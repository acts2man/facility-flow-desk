// Patch policy for the autonomous developer. PURE: data in, verdict out. Used in two places that must agree:
//   - inside the agent container (early feedback so the agent can repair a rejected patch), and
//   - in the trusted publisher on the host, which is the only copy whose verdict counts.
//
// DESIGN. The earlier proposals classified a change by tier and let a human approve it. Here the default is REFUSAL:
//   1. every changed path must match the task's own allowlist (the task names the few files it may touch), AND
//   2. no changed path may match the hard-deny list or the name-based deny, whatever the task says, AND
//   3. the change must be additive/modifying text only: no deletes, no symlinks, no submodules, no mode changes, no
//      binaries, no odd file names, and it must stay under the file and line caps.
// Anything that cannot be classified is refused (fail closed).

import { scanText } from "./secretScan.mjs";

/** Convert a glob (`**`, `*`, `?`) to an anchored RegExp. `**` crosses `/`; `*` and `?` do not. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") { i++; re += "(?:[\\s\\S]*/)?"; } // `**/` also matches zero directories
        else re += "[\\s\\S]*"; // NOT ".*": "." skips line separators, which would let a path hide from a directory glob
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (".+^${}()|[]\\".includes(c)) re += "\\" + c;
    else re += c;
  }
  return new RegExp("^" + re + "$");
}

const cache = new Map();
export function matchesGlob(glob, path) {
  let re = cache.get(glob);
  if (!re) { re = globToRegExp(glob); cache.set(glob, re); }
  return re.test(path);
}
export const matchesAny = (globs, path) => globs.some((g) => matchesGlob(g, path));

/**
 * Why a path cannot be classified safely, or null when it is ordinary. Control characters, line/paragraph separators,
 * bidi and zero-width characters, replacement characters, NUL, dot segments and non-canonical separators are refused.
 */
export function unusualPathReason(path) {
  const p = String(path ?? "");
  if (p === "") return "empty path";
  if (/[\u0000-\u001f\u007f\u0080-\u009f]/.test(p)) return "control character in path";
  if (/[\u2028\u2029]/.test(p)) return "Unicode line/paragraph separator in path";
  if (/[\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff]/.test(p)) return "bidi or zero-width character in path";
  if (p.includes("\ufffd")) return "invalid UTF-8 bytes in path";
  if (p.includes("\\")) return "backslash in path";
  if (p.split("/").some((s) => s === ".." || s === ".")) return "dot segment in path";
  if (p.startsWith("/") || p.includes("//") || p.endsWith("/")) return "non-canonical path";
  if (/(^|\/)\.git(\/|$)/i.test(p)) return "path inside .git";
  return null;
}

/** Paths no task may ever touch: the agent's own tooling, governance, data layer, money, secrets and build config. */
export const HARD_DENY_GLOBS = [
  // governance, tooling, CI: the agent must not be able to change its own rules or the pipeline
  ".github/**", ".claude/**", "infra/**", "scripts/**", "docs/agent/**",
  // database, edge functions, migrations, legacy platform
  "supabase/**", "db/**", "base44/**", "src/api/**", "src/integrations/**",
  // access control and client configuration
  "src/lib/permissions.js", "src/lib/threadAccess.js", "src/lib/alertVisibility.js",
  "src/lib/supabaseClient.js", "src/lib/supabaseConfig.js",
  // billing, payments, payouts, payroll, 1099
  "src/components/payments/**", "src/lib/payment*.js", "src/lib/payout*.js", "src/lib/payroll*.js", "src/lib/invoice*.js",
  "src/lib/pni*.js", "src/lib/vendor1099.js",
  "src/lib/transportPayouts.js", "src/lib/transportRidePricing.js", "src/lib/transportRides.js",
  "src/pages/Payments.jsx", "src/pages/CheckRegister.jsx", "src/pages/Form1099Report.jsx", "src/pages/PayoutRuns.jsx",
  "src/pages/PayoutPreview.jsx", "src/pages/PayoutStatements.jsx", "src/pages/TransportationPayouts.jsx",
  // operating documents
  "BILLING_GUARDRAIL.md", "CLAUDE.md", "CLAUDE_OPERATING_RULES.md", "docs/PAYMENT_1099_ARCHITECTURE.md", "docs/MIGRATION*.md", "docs/TASK_*.md",
  // dependencies and build/deploy configuration
  "package.json", "package-lock.json", "bun.lock", "bun.lockb", "pnpm-lock.yaml", "yarn.lock", ".npmrc",
  "vite.config.js", "vitest.config.js", "eslint.config.js", "jsconfig.json", "tailwind.config.js", "postcss.config.js",
  "netlify.toml", "vercel.json", "index.html", "public/_redirects", "public/_headers",
  ".gitignore", ".gitattributes", ".dockerignore",
  // secrets, keys, generated and vendored trees
  ".env*", "**/.env*", "**/*.sql", "**/*.pem", "**/*.key", "**/*.p12", "**/node_modules/**", "**/dist/**",
];

/** Files whose NAME suggests money, credentials or access control are refused wherever they live. Fail closed. */
export const NAME_DENY_REGEX = /(billing|payment|payout|invoice|payroll|1099|credential|secret|password|token|ledger|migration|permission)/i;

/** Added lines matching these are refused in every task. */
export const ALWAYS_FORBIDDEN_ADDED = [
  { label: "eval()", re: /\beval\s*\(/ },
  { label: "new Function()", re: /\bnew\s+Function\s*\(/ },
  { label: "child_process", re: /\bchild_process\b/ },
  { label: "process.binding", re: /\bprocess\.binding\b/ },
  { label: "document.write", re: /\bdocument\.write\s*\(/ },
  { label: "dangerouslySetInnerHTML", re: /dangerouslySetInnerHTML/ },
  { label: "inline <script>", re: /<script[\s>]/i },
];

const DEFAULT_CAPS = { max_files: 6, max_added_lines: 600 };

/**
 * @param files  [{ filename, status: 'added'|'modified'|'removed', mode, old_mode, added, deleted, binary }]
 * @param task   a validated task (see task.mjs)
 * @param added  optional { [path]: [{ line, text }] } added lines per file, for the content scan
 * @returns { ok, violations: [{ rule, file, why }], totals }
 */
export function evaluatePatch({ files, task, added = null }) {
  const violations = [];
  const v = (rule, file, why) => violations.push({ rule, file: JSON.stringify(String(file)), why });
  const maxFiles = task.max_files ?? DEFAULT_CAPS.max_files;
  const maxAdded = task.max_added_lines ?? DEFAULT_CAPS.max_added_lines;
  const allowed = task.allowed_paths ?? [];
  const extraDeny = task.forbidden_paths ?? [];

  if (!Array.isArray(files)) return { ok: false, violations: [{ rule: "input", file: '""', why: "no change list" }], totals: { files: 0, added: 0 } };
  if (files.length === 0) v("empty", "", "the patch changes nothing");
  if (files.length > maxFiles) v("too-many-files", "", `${files.length} files changed, the task allows ${maxFiles}`);

  let addedLines = 0;
  for (const f of files) {
    const p = f.filename;
    const odd = unusualPathReason(p);
    if (odd) { v("unusual-path", p, odd); continue; }
    if (f.mode === "120000" || f.old_mode === "120000") v("symlink", p, "symlinks are not allowed");
    if (f.mode === "160000" || f.old_mode === "160000") v("submodule", p, "submodules are not allowed");
    if (f.status === "removed") v("deletion", p, "deleting files is not allowed in V1");
    if (f.status === "modified" && f.old_mode && f.mode && f.old_mode !== f.mode) v("mode-change", p, `file mode ${f.old_mode} -> ${f.mode}`);
    if (f.status === "added" && f.mode && f.mode !== "100644") v("mode", p, `new file has mode ${f.mode}; only plain 100644 files are allowed`);
    if (f.binary) v("binary", p, "binary files are not allowed");
    if (matchesAny(HARD_DENY_GLOBS, p)) v("hard-deny", p, "protected path: never changed by the agent");
    if (extraDeny.length && matchesAny(extraDeny, p)) v("task-forbidden", p, "the task forbids this path");
    if (NAME_DENY_REGEX.test(p.split("/").pop())) v("name-deny", p, "the file name suggests money, credentials or access control");
    if (!matchesAny(allowed, p)) v("not-allowed", p, "not in the task's allowed_paths");
    addedLines += Number.isFinite(f.added) ? f.added : 0;
  }
  if (addedLines > maxAdded) v("too-many-lines", "", `${addedLines} added lines, the task allows ${maxAdded}`);

  if (added) {
    const taskPatterns = (task.forbidden_added_patterns ?? []).map((s) => ({ label: `task pattern /${s}/`, re: new RegExp(s) }));
    for (const [path, lines] of Object.entries(added)) {
      for (const { line, text } of lines) {
        for (const r of ALWAYS_FORBIDDEN_ADDED) if (r.re.test(text)) v("forbidden-content", path, `${r.label} at line ${line}`);
        for (const r of taskPatterns) if (r.re.test(text)) v("forbidden-content", path, `${r.label} at line ${line}`);
        for (const label of scanText(text)) v("secret", path, `${label} at line ${line}`);
      }
    }
  }
  return { ok: violations.length === 0, violations, totals: { files: files.length, added: addedLines } };
}
