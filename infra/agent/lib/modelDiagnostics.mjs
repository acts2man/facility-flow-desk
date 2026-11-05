// Safe diagnostics for a failed model run. The Claude CLI fails with exit code 1 for very different reasons (a refused request, a bad key,
// an unreachable gateway, a bad flag, a read-only config path, a timeout...). This module turns its raw stdout/stderr into a CATEGORY plus a
// short, scrubbed excerpt. It never returns raw output: keys, bearer tokens, JWTs, emails, phone numbers, SSN/ID-like numbers, dates,
// URLs' query strings and credentials are removed, control characters are stripped and the length is capped. The categories carry the
// diagnosis; the excerpt is only a hint.

const ESC = String.fromCharCode(27);
const CTRL = new RegExp("[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]", "g");

export function scrub(text, max = 300) {
  let s = String(text ?? "");
  s = s.replace(new RegExp(`${ESC}\\][^\\u0007${ESC}]*(?:\\u0007|${ESC}\\\\)?`, "g"), "").replace(new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g"), "").replace(CTRL, " ");
  s = s
    .replace(/sk-ant-[A-Za-z0-9_-]{6,}/g, "[key]")
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}\b|github_pat_[A-Za-z0-9_]{10,}/g, "[token]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/g, "[jwt]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer [redacted]")
    .replace(/((?:x-api-key|authorization|api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd|cookie)\s*["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi, "$1[redacted]")
    .replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "[email]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, (u) => u.replace(/\/\/[^/@\s]*@/, "//").replace(/[?#].*$/, "?[query]"))
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[id]")
    .replace(/(?<![\w.])(?:\+?\d{1,2}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, "[phone]")
    .replace(/\b(?:19|20)\d{2}[-/]\d{1,2}[-/]\d{1,2}\b|\b\d{1,2}\/\d{1,2}\/(?:19|20)?\d{2}\b/g, "[date]")
    .replace(/\b\d{9,}\b/g, "[number]");
  return s.replace(/\s+/g, " ").trim().slice(0, max);
}

export const CATEGORIES = ["timeout", "cli-missing", "cli-install", "cli-usage", "cli-config", "account-limit", "auth", "gateway-refused", "gateway-limit", "gateway-upstream",
  "gateway-unreachable", "provider-rate-limit", "provider-unavailable", "provider-rejected", "model-not-found", "budget-exceeded", "killed", "unknown"];

const SUMMARY = {
  timeout: "The model process did not finish before its deadline and was killed.",
  "cli-missing": "The Claude CLI could not be started (not installed or not executable in the sandbox).",
  "cli-install": "The Claude CLI is installed but its native component or platform support is missing.",
  "cli-usage": "The Claude CLI rejected its command-line flags or arguments.",
  "cli-config": "The Claude CLI could not read or write its configuration/state directory (read-only or permission problem).",
  "account-limit": "The Anthropic account reported a spend, credit or usage limit.",
  auth: "The Anthropic API (or the gateway) rejected the credentials.",
  "gateway-refused": "OUR model gateway refused the request (it enforces limits on tokens, tools, models, headers and paths).",
  "gateway-limit": "OUR model gateway stopped the run because a request, volume or concurrency cap was reached.",
  "gateway-upstream": "The gateway could not reach or validate the Anthropic API host.",
  "gateway-unreachable": "The Claude CLI could not connect to the gateway (name resolution, connection refused or reset).",
  "provider-rate-limit": "The Anthropic API rate-limited the request.",
  "provider-unavailable": "The Anthropic API reported an overload or server error.",
  "provider-rejected": "The Anthropic API rejected the request as invalid.",
  "model-not-found": "The requested model does not exist or is not available to this key.",
  "budget-exceeded": "The CLI stopped because its own spend budget for the call was reached.",
  killed: "The model process was killed by a signal (often the sandbox memory limit).",
  unknown: "The model run failed for a reason this tool does not recognise; see the excerpt.",
};

// messages produced by infra/agent/proxy/model-gateway.mjs (kept in one place so a change there is noticed by the tests)
export const GATEWAY_REFUSALS = [/max_tokens must be/i, /mcp_servers refused/, /container refused/, /server tool .* refused/i, /model not allowed/i, /anthropic-beta feature refused/i, /body is not (json|an object)/i, /POST only/, /\bnot found\b/i, /upstream (lookup failed|address refused|error)/i];
const GATEWAY_LIMITS = [/request cap reached/i, /total request volume cap/i, /too many concurrent/i, /body too large/i];

/** The CLI's final JSON line, if there is one (fields we use are generic status data, never the model's content). */
export function lastJson(stdout) {
  const lines = String(stdout ?? "").trim().split("\n").reverse();
  for (const l of lines.slice(0, 5)) { try { const j = JSON.parse(l); if (j && typeof j === "object") return j; } catch { /* next */ } }
  return null;
}

export function classifyModelFailure({ exitCode = null, signal = null, timedOut = false, spawnError = null, stdout = "", stderr = "" } = {}) {
  const j = lastJson(stdout);
  const status = Number.isInteger(j?.api_error_status) ? j.api_error_status : (/\bAPI Error:?\s*(\d{3})\b/.exec(`${j?.result ?? ""} ${stderr}`)?.[1] ? Number(/\bAPI Error:?\s*(\d{3})\b/.exec(`${j?.result ?? ""} ${stderr}`)[1]) : null);
  const text = `${j?.is_error ? (j.result ?? "") : ""}\n${stderr}\n${j ? "" : stdout}`.slice(0, 20000);
  const has = (re) => re.test(text);
  let cat = "unknown";
  if (timedOut) cat = "timeout";
  else if (spawnError?.code === "ENOENT" || exitCode === 127 || has(/claude: (command )?not found|ENOENT.*claude/i)) cat = "cli-missing";
  else if (has(/native binary not installed|could not find (the )?native|platform .* not supported|GLIBC_|exec format error|cannot execute binary/i)) cat = "cli-install";
  else if (has(/unknown (option|argument|command)|required option|invalid (choice|argument|value) for|error: option|did you mean|Usage: claude/i) && status === null) cat = "cli-usage";
  else if (has(/credit balance|spend limit|usage limit|billing|payment required|workspace.*(limit|budget)|monthly.*limit/i) || status === 402) cat = "account-limit";
  else if (status === 401 || has(/invalid api key|invalid x-api-key|authentication[_ ]error|please run \/login|not logged in|unauthorized/i) || (status === 403 && has(/permission|forbidden|not allowed/i) && !GATEWAY_REFUSALS.some((r) => r.test(text)))) cat = "auth";
  else if (GATEWAY_LIMITS.some((r) => r.test(text))) cat = "gateway-limit";
  else if (GATEWAY_REFUSALS.some((r) => r.test(text)) && [400, 403, 404, 405, 502, null].includes(status)) cat = /upstream/i.test(text) ? "gateway-upstream" : "gateway-refused";
  else if (status === 429 || has(/rate_limit_error|rate limit/i)) cat = "provider-rate-limit";
  else if (status === 529 || (status !== null && status >= 500) || has(/overloaded_error|api_error|service unavailable/i)) cat = "provider-unavailable";
  else if (status === 404 && has(/model|not_found_error/i)) cat = "model-not-found";
  else if (has(/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|fetch failed|unable to connect|socket hang up|connection error|network error|getaddrinfo/i)) cat = "gateway-unreachable";
  else if (has(/exceeded.*budget|max.?budget|budget.*exceeded/i)) cat = "budget-exceeded";
  else if (status === 400 || has(/invalid_request_error/i)) cat = "provider-rejected";
  else if (has(/EROFS|EACCES|EPERM|read-only file system|permission denied|ENOSPC|no space left|cannot (create|write|open) .*\.claude|settings.*(invalid|error|parse)/i)) cat = "cli-config";
  else if (signal || exitCode === 137 || exitCode === 143) cat = "killed";
  const excerpt = scrub(j?.is_error ? `${j.result ?? ""} ${stderr}` : `${stderr} ${j ? "" : stdout}`, 300);
  return { category: cat, summary: SUMMARY[cat], http_status: status, exit_code: Number.isInteger(exitCode) ? exitCode : null, signal: signal ? String(signal).slice(0, 12) : null, cli_subtype: typeof j?.subtype === "string" ? scrub(j.subtype, 40) : null, excerpt };
}

/** Host side: never trust a diagnosis that came out of the container. Re-validate the shape and re-scrub every string. */
export function sanitizeDiagnosis(d) {
  if (!d || typeof d !== "object") return null;
  const cat = CATEGORIES.includes(d.category) ? d.category : "unknown";
  const int = (v) => (Number.isInteger(v) && v >= 0 && v < 1000 ? v : null);
  return { category: cat, summary: SUMMARY[cat], http_status: int(d.http_status), exit_code: int(d.exit_code), signal: typeof d.signal === "string" ? scrub(d.signal, 12) : null, cli_subtype: typeof d.cli_subtype === "string" ? scrub(d.cli_subtype, 40) : null, excerpt: scrub(d.excerpt, 300) };
}

/** Summarise the gateway's own log (counts only: no headers, bodies or keys are ever logged). */
export function summarizeGatewayLog(text) {
  const out = { listening: false, forwarded: 0, upstream_status: {}, refused: {}, lines: 0 };
  const bump = (o, k) => { if (Object.keys(o).length < 30 || k in o) o[k] = (o[k] ?? 0) + 1; };
  for (const line of String(text ?? "").split("\n").slice(-2000)) {
    let e; try { e = JSON.parse(line); } catch { continue; } if (!e || typeof e !== "object") continue; out.lines++;
    if (e.event === "listening") out.listening = true;
    else if (e.event === "forwarded") out.forwarded++;
    else if (e.event === "upstream" && Number.isInteger(e.status)) bump(out.upstream_status, String(e.status));
    else if (e.event === "refused") bump(out.refused, `${Number.isInteger(e.code) ? e.code : "?"} ${scrub(e.why ?? e.path ?? "", 80)}`.trim());
  }
  return out;
}
