// Pure logic for protected-path enforcement. No I/O: everything here takes data
// in and returns data out so it can be unit-tested
// (scripts/__tests__/protectedPaths.test.js) and reused by both
//   - scripts/check-protected-paths.mjs   (CI, trusted checkout of the base branch)
//   - .claude/hooks/guard.mjs             (local Claude Code PreToolUse guards)
//
// Rules live in docs/agent/protected-paths.json. Policy: docs/agent/AUTONOMOUS_WORKFLOW.md.

/** Convert a glob (`**`, `*`, `?`) to an anchored RegExp. `**` crosses `/`, `*` and `?` do not. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          re += "(?:.*/)?"; // `**/` also matches zero directories
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(c)) {
      re += "\\" + c;
    } else {
      re += c;
    }
  }
  return new RegExp("^" + re + "$");
}

const globCache = new Map();
export function matchesGlob(glob, path) {
  let re = globCache.get(glob);
  if (!re) {
    re = globToRegExp(glob);
    globCache.set(glob, re);
  }
  return re.test(normalizePath(path));
}

export function normalizePath(p) {
  return String(p || "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

/** Every rule whose path patterns match `path`. */
export function matchPath(rules, path) {
  const p = normalizePath(path);
  const hits = [];
  for (const rule of rules.rules) {
    const pattern = rule.patterns.find((g) => matchesGlob(g, p));
    if (pattern) hits.push({ rule, pattern });
  }
  return hits;
}

/** Added lines of a unified-diff patch, without the leading "+". */
export function addedLines(patch) {
  if (!patch) return [];
  return patch
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1));
}

/**
 * Evaluate a set of changed files against the rules.
 * files: [{ filename, status, patch?, previous_filename? }]  (GitHub "pulls/files" shape)
 * Returns { findings, requiredTier, needsAlsoChanged }.
 * A rename counts for BOTH the old and the new path. A missing patch on a file that a content
 * rule could apply to fails closed (treated as a match: "cannot scan").
 */
export function evaluateChange(rules, files) {
  const findings = [];
  const changed = new Set();
  for (const f of files) {
    changed.add(normalizePath(f.filename));
    if (f.previous_filename) changed.add(normalizePath(f.previous_filename));
  }

  for (const f of files) {
    const paths = [f.filename, f.previous_filename].filter(Boolean);
    for (const path of paths) {
      for (const { rule, pattern } of matchPath(rules, path)) {
        findings.push({ ruleId: rule.id, tier: rule.tier, file: path, why: `matches ${pattern}`, reason: rule.reason });
      }
    }
    for (const rule of rules.rules) {
      for (const cp of rule.contentPatterns || []) {
        if (!paths.some((p) => cp.appliesTo.some((g) => matchesGlob(g, p)))) continue;
        if (f.status === "removed") continue;
        if (f.patch == null) {
          findings.push({ ruleId: rule.id, tier: rule.tier, file: f.filename, why: `diff not available, cannot scan for: ${cp.label}`, reason: rule.reason });
          continue;
        }
        const re = new RegExp(cp.regex, "i");
        if (addedLines(f.patch).some((l) => re.test(l))) {
          findings.push({ ruleId: rule.id, tier: rule.tier, file: f.filename, why: cp.label, reason: rule.reason });
        }
      }
    }
  }

  const requiredTier = findings.reduce((m, x) => Math.max(m, x.tier), 0);
  const needsAlsoChanged = [];
  for (const ruleId of new Set(findings.map((f) => f.ruleId))) {
    const rule = rules.rules.find((r) => r.id === ruleId);
    for (const must of rule.requiresAlsoChanged || []) {
      if (!changed.has(normalizePath(must))) needsAlsoChanged.push({ ruleId, file: must });
    }
  }
  return { findings, requiredTier, needsAlsoChanged };
}

/**
 * Decide whether a PR is authorized for `requiredTier`.
 * Evidence is bound to the head SHA, so any later push invalidates it.
 *   comments: [{ user: {login}, body, author_association }]
 *   reviews:  [{ user: {login}, state, commit_id }]
 */
export function evaluateAuthorization({ rules, requiredTier, headSha, comments = [], reviews = [] }) {
  if (requiredTier === 0) return { ok: true, via: "no protected paths touched" };
  const authorizers = new Set((rules.authorizers || []).map((s) => s.toLowerCase()));
  const sha = String(headSha || "").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(sha)) return { ok: false, via: "head sha unavailable" };

  const tierRank = (t) => (t === "tier3" ? 3 : 2);
  for (const c of comments) {
    if (!authorizers.has(String(c.user?.login || "").toLowerCase())) continue;
    if (!["OWNER", "MEMBER", "COLLABORATOR"].includes(c.author_association)) continue;
    const m = String(c.body || "").match(/^\s*\/authorize-protected\s+(tier2|tier3)\s+([0-9a-f]{40})\s*$/im);
    if (!m || m[2].toLowerCase() !== sha) continue;
    if (tierRank(m[1]) < requiredTier) continue;
    if (requiredTier === 3 && !/I authorize modification to\s+\S.*\s+for\s+\S/i.test(c.body)) continue;
    return { ok: true, via: `comment by ${c.user.login} (${m[1]})` };
  }
  if (requiredTier === 2) {
    for (const r of reviews) {
      if (r.state === "APPROVED" && String(r.commit_id || "").toLowerCase() === sha && authorizers.has(String(r.user?.login || "").toLowerCase())) {
        return { ok: true, via: `approving review by ${r.user.login}` };
      }
    }
  }
  return { ok: false, via: "no valid authorization for the current head commit" };
}

// ───────────────────────────── local guards (Claude Code hooks) ─────────────────────────────

/** auth: value of CLAUDE_PROTECTED_AUTH ("", "tier2", "tier3"). */
export function authRank(auth) {
  const v = String(auth || "").toLowerCase();
  return v === "tier3" ? 3 : v === "tier2" ? 2 : 0;
}

/** Decision for a write to `relPath`. Returns { decision: "allow"|"deny", reason }. */
export function checkWritePath(rules, relPath, auth) {
  const hits = matchPath(rules, relPath);
  const top = hits.reduce((m, h) => Math.max(m, h.rule.tier), 0);
  if (top === 0 || authRank(auth) >= top) return { decision: "allow" };
  const h = hits.find((x) => x.rule.tier === top);
  return {
    decision: "deny",
    reason:
      `PROTECTED PATH (tier ${top}, rule "${h.rule.id}"): ${relPath}\n${h.rule.reason}\n` +
      `Do not edit it. Stop and present the proposed change and its risks to the owner. ` +
      (top === 3
        ? `Tier 3 needs the exact-form authorization from BILLING_GUARDRAIL.md ("Yes, I authorize modification to [function] for [reason]"). `
        : `Tier 2 needs the owner's explicit approval. `) +
      `Docs: ${(h.rule.docs || []).join(", ")}. The owner enables edits by launching with CLAUDE_PROTECTED_AUTH=tier${top}.`,
  };
}

/** Split a shell command into simple segments (best effort; deny-biased). */
export function splitShell(cmd) {
  return String(cmd)
    .split(/&&|\|\||;|\||\n|&(?!>)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Decision for a Bash command, for every agent in the repo. */
export function checkBashCommand(rules, cmd, auth) {
  const text = String(cmd || "");
  for (const r of rules.bash.denyAlways) {
    if (new RegExp(r.regex, "i").test(text)) return { decision: "deny", reason: `BLOCKED shell command: ${r.why}` };
  }
  for (const r of rules.bash.askAlways) {
    if (new RegExp(r.regex, "i").test(text)) return { decision: "ask", reason: `Needs the owner's OK: ${r.why}` };
  }
  const writes = rules.bash.writeTokens.some((t) => new RegExp(t).test(text));
  if (writes) {
    const tokens = text.split(/[\s"'=<>(),]+/).filter((t) => t.includes("/") || t.includes("."));
    for (const t of tokens) {
      const cleaned = t.replace(/^\.\//, "").replace(/^\/home\/user\/[^/]+\//, "");
      const d = checkWritePath(rules, cleaned, auth);
      if (d.decision === "deny") return { decision: "deny", reason: `A shell command appears to write a protected path (${cleaned}).\n${d.reason}` };
    }
  }
  return { decision: "allow" };
}

const READONLY_COMMANDS = new Set([
  "ls", "cat", "head", "tail", "wc", "grep", "rg", "find", "tree", "stat", "file", "pwd", "echo", "sort", "uniq", "cut", "tr", "diff", "basename", "dirname", "realpath", "date", "true", "false", "test", "[", "jq", "awk", "nl", "column", "md5sum", "sha1sum", "sha256sum",
]);
const READONLY_GIT = new Set(["log", "diff", "show", "status", "blame", "ls-files", "ls-tree", "rev-parse", "rev-list", "branch", "describe", "shortlog", "cat-file", "merge-base", "name-rev", "grep", "remote", "fetch", "config"]);
const ALLOWED_NODE_SCRIPTS = /^node\s+scripts\/(lint-migrations|lint-fetch-limits|lint-import-cycles|lint-ratchet|check-protected-paths)\.mjs\b/;

/**
 * Read-only Bash for explorer / reviewer / migration analyst. Every segment must be an
 * allow-listed read command. No redirection, no command substitution, no in-place editors.
 * `extra` is a list of additional regexes (strings) that are allowed as whole segments.
 */
export function checkReadonlyBash(cmd, extra = []) {
  const text = String(cmd || "");
  if (/[`]|\$\(|<\(|>\(/.test(text)) return { decision: "deny", reason: "Read-only agent: command substitution is not allowed." };
  if (text.replace(/2>&1/g, "").replace(/\d?>\s*\/dev\/null/g, "").includes(">")) {
    return { decision: "deny", reason: "Read-only agent: output redirection is not allowed." };
  }
  for (const seg of splitShell(text.replace(/\d?>&\d/g, ""))) {
    const words = seg.split(/\s+/);
    const first = words[0];
    if (extra.some((e) => new RegExp(e).test(seg))) continue;
    if (ALLOWED_NODE_SCRIPTS.test(seg)) continue;
    if (first === "git") {
      const sub = words.slice(1).find((w) => !w.startsWith("-"));
      if (!READONLY_GIT.has(sub)) return { decision: "deny", reason: `Read-only agent: git ${sub || ""} is not allowed.` };
      if (sub === "branch" && words.some((w) => /^-(d|D|m|M|c|C)$|^--(delete|move|copy)$/.test(w))) return { decision: "deny", reason: "Read-only agent: branch modification is not allowed." };
      if (sub === "config" && !words.includes("--get") && !words.includes("--list")) return { decision: "deny", reason: "Read-only agent: git config is read-only." };
      if (sub === "remote" && words.some((w) => /^(add|remove|rename|set-url|prune)$/.test(w))) return { decision: "deny", reason: "Read-only agent: remote changes are not allowed." };
      continue;
    }
    if (first === "find" && /-(delete|exec|execdir|ok|fprint|fls)\b/.test(seg)) return { decision: "deny", reason: "Read-only agent: find with -delete/-exec is not allowed." };
    if (first === "sed" && !/\s-n\b/.test(seg)) return { decision: "deny", reason: "Read-only agent: sed only with -n." };
    if (first === "sed" && /\s-[a-zA-Z]*i|--in-place/.test(seg)) return { decision: "deny", reason: "Read-only agent: sed -i is not allowed." };
    if (first === "awk" && /system\(|>\s*"/.test(seg)) return { decision: "deny", reason: "Read-only agent: awk may not run commands or write files." };
    if (!READONLY_COMMANDS.has(first) && first !== "sed") {
      return { decision: "deny", reason: `Read-only agent: \`${first}\` is not on the read-only allowlist.` };
    }
  }
  return { decision: "allow" };
}

/** Allow a write only when `relPath` matches one of `allowedGlobs`, and still respect protection. */
export function checkRestrictedWrite(rules, relPath, allowedGlobs, auth) {
  if (!allowedGlobs.some((g) => matchesGlob(g, relPath))) {
    return { decision: "deny", reason: `This agent may only write: ${allowedGlobs.join(", ")}. Not allowed: ${relPath}` };
  }
  return checkWritePath(rules, relPath, auth);
}

/** Read-only SQL gate for the Supabase MCP execute_sql tool. */
export function checkReadonlySql(rules, query) {
  const raw = String(query || "");
  const stripped = raw
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "''")
    .trim()
    .replace(/;\s*$/, "");
  if (!stripped) return { decision: "deny", reason: "Empty SQL." };
  if (stripped.includes(";")) return { decision: "deny", reason: "Only one SQL statement is allowed." };
  const first = stripped.split(/\s+/)[0].toLowerCase().replace(/^\(+/, "");
  if (!rules.sql.allowedFirstWords.includes(first)) return { decision: "deny", reason: `Live SQL must be read-only; statements starting with "${first}" are not allowed. Schema reaches production only through a merged migration file (CLAUDE.md section 0A).` };
  const lower = stripped.toLowerCase();
  for (const w of rules.sql.forbiddenWords) {
    if (new RegExp(`(^|[^a-z0-9_])${w}([^a-z0-9_]|$)`).test(lower)) {
      return { decision: "deny", reason: `Live SQL must be read-only; the word "${w}" is not allowed. Run it as a dry run inside BEGIN...ROLLBACK yourself, or hand it to the owner.` };
    }
  }
  return { decision: "allow" };
}
