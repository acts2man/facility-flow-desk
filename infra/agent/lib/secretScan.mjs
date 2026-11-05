// Secret detection shared by the snapshot scan (host) and the patch content scan (agent container and publisher).
// Returns LABELS only. The matched text is never returned, logged or printed.

import { Buffer } from "node:buffer";

const LIT = "[A-Za-z0-9._~+/=-]{20,}";

/** High-confidence patterns: a hit here is a real secret shape. Used for the snapshot and the patch scan. */
export const HIGH_CONFIDENCE = [
  { label: "private-key-block", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: "anthropic-key", re: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { label: "github-token", re: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|github_pat_[A-Za-z0-9_]{40,}/ },
  { label: "aws-access-key", re: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { label: "stripe-live-key", re: /\b[sr]k_live_[A-Za-z0-9]{16,}/ },
  { label: "slack-token", re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { label: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { label: "legacy-scheduler-token", re: /tsk_[0-9a-f]{12,}/ },
  { label: "token-literal-beside-name", re: new RegExp(`cron[_-]?token["']?\\s*[:=,]\\s*\\\\?["']${LIT}\\\\?["']`, "i") },
];

/** Broader patterns (more false positives): used on ADDED lines only. */
export const GENERIC = [
  { label: "credential-assignment", re: /\b(api[_-]?key|secret|passwd|password|access[_-]?token|auth[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["'][A-Za-z0-9._~+/=-]{24,}["']/i },
  { label: "bearer-literal", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{30,}/ },
  { label: "database-url-with-password", re: /postgres(ql)?:\/\/[^:/\s'"@]+:[^@\s'"]{4,}@[^\s'"/]+/ },
];

const JWT = /eyJ[A-Za-z0-9_-]{10,}\.(eyJ[A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}/g;

/** A JWT whose role is not `anon` is a secret (service_role etc.). The public anon key is allowed. */
function jwtLabels(text) {
  const out = [];
  for (const m of text.matchAll(JWT)) {
    try {
      let seg = m[1]; seg += "=".repeat((4 - (seg.length % 4)) % 4);
      const role = JSON.parse(Buffer.from(seg.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")).role;
      if (role !== "anon") out.push("jwt-non-anon-role");
    } catch { out.push("jwt-undecodable"); }
  }
  return out;
}

/** Labels of every secret shape found in `text` (deduplicated). `strict` adds the broader generic patterns. */
export function scanText(text, { strict = true } = {}) {
  const t = String(text ?? "");
  const found = new Set();
  for (const p of HIGH_CONFIDENCE) if (p.re.test(t)) found.add(p.label);
  if (strict) for (const p of GENERIC) if (p.re.test(t)) found.add(p.label);
  for (const l of jwtLabels(t)) found.add(l);
  return [...found];
}

/** Environment files must never be part of a snapshot or a patch. */
export const isEnvFile = (path) => /(^|\/)\.env(\.|$)/.test(path) || /(^|\/)\.(netrc|npmrc|pgpass|git-credentials)$/.test(path);
