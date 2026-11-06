#!/usr/bin/env node
// Claude Code "ticket session" worker — strictly interactive, no daemon, no CLI shell-out.
//
// WHAT THIS IS. A one-shot CLI the owner runs inside their own `claude` session. It:
//   1. polls public.ai_dev_session_threads() for a thread waiting for its reply,
//   2. fetches the redacted ticket context + the thread's own messages,
//   3. prints a prompt to stdout,
//   4. reads ONE JSON object on stdin,
//   5. posts it back to the thread as a message / question / plan / finding,
//   6. exits.
//
// IT DOES NOT: shell out to `claude`, loop, run unattended, write files, run git, hold any Claude credential.
// There is NO --watch flag on purpose. See `docs/agent/UNIFIED_AI_SUPPORT.md` for the reasoning.
//
// HOW THE OWNER USES IT (two allowed modes):
//   Mode A — copy / paste. The owner runs this script at a terminal, reads the prompt, pastes it into their own
//            `claude` session, copies the JSON reply back, pastes it on stdin, Ctrl-D.
//   Mode B — inside a running `claude` session, the owner asks Claude Code to run this script. Claude Code reads
//            the printed prompt through its ordinary bash-tool stdout, writes the JSON reply through its ordinary
//            stdin. This is "ordinary use of Claude Code" (the compliance exception). A single tool call per tick.
// Both modes keep a human in the loop. Neither programmatically invokes `claude -p` for the owner.
//
// SUBSCRIPTION COMPLIANCE. Anthropic's compliance page permits "an end user signing in to the unmodified Claude Code
// binary with their own Claude subscription", and prohibits third-party products from routing / storing subscription
// credentials for their users. This script never sees a Claude credential. The scoped token below authenticates to
// Supabase only; it is NOT an Anthropic OAuth token.
import process from "node:process";

const IS_MAIN = import.meta.url === `file://${process.argv[1]}`;
const SB_URL = process.env.SUPABASE_URL;
const SB_KEY = process.env.SUPABASE_ANON_KEY;
const TOKEN = process.env.AI_DEV_SESSION_TOKEN;
const THREAD_ARG = (() => {
  const i = process.argv.indexOf("--thread");
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
})();
if (IS_MAIN && (!SB_URL || !SB_KEY || !TOKEN)) {
  console.error("Set SUPABASE_URL, SUPABASE_ANON_KEY and AI_DEV_SESSION_TOKEN before running.");
  process.exit(2);
}

async function rpc(name, args) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${name} ${r.status}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : null;
}

/**
 * Build the prompt. The protected-paths list below is informational only — the real gates are the harness policy
 * (infra/agent/lib/policy.mjs), RLS, SECURITY DEFINER, and manual PR merge.
 */
export function renderPrompt(thread) {
  const c = thread.context || {};
  const t = c.ticket || {};
  const pd = c.prior_triage || null;
  const lines = [
    `# Support ticket ${t.ticket_number || "(no number)"}`,
    "",
    "## Classification (decided by the platform, not by you)",
    `- Classification: ${thread.thread.classification || "(not set)"}`,
    `- CRM module: ${thread.thread.module_id || "(not identified)"}`,
    `- Protected review: ${thread.thread.protected_review ? "YES — this ticket touches billing, payroll, authentication or other protected code. Do NOT propose edits to those files. Describe what should change in prose and stop." : "no"}`,
    "",
    "## Ticket (health details masked by the server before you see it)",
    `Subject: ${t.subject || ""}`,
    `Category: ${t.category || ""} | Reporter role: ${t.reporter_role || ""} | From: ${t.referrer_path || "(unknown page)"}`,
    "",
    (t.description || "").slice(0, 3000),
    "",
  ];
  if (pd) {
    lines.push("## Prior AI triage (treat it as a hypothesis to verify, not a conclusion)",
      `- Confidence: ${pd.confidence} | Fix type: ${pd.fix_type} | Classification: ${pd.classification || "n/a"}`,
      `Root cause: ${pd.root_cause || ""}`,
      `Proposed fix: ${pd.proposed_fix || ""}`,
      `Evidence: ${pd.evidence || ""}`, "");
  }
  if ((c.messages || []).length) {
    lines.push("## Ticket thread (oldest first)");
    for (const m of c.messages) lines.push(`[${m.author_kind}] ${m.body}`);
    lines.push("");
  }
  lines.push("## Engineering conversation so far");
  for (const m of thread.messages) lines.push(`[${m.author}] (${m.kind}) ${m.body}`);
  lines.push("",
    "## Your task",
    "Decide ONE next step and reply with a single strict JSON object on a line by itself:",
    '  {"kind":"message"|"question"|"plan"|"finding","body":"..."}',
    "",
    "- Ask clarifying questions before investigating anything ambiguous (kind=question).",
    "- Bug or missing feature: produce a plan (kind=plan) naming files, the test you will add, and what you will NOT touch.",
    "  If protected review is YES, your plan must NOT propose edits to files whose path contains any of: billing/, payment/,",
    "  payout/, payroll/, 1099, permissions.js, threadAccess.js, migration, supabase/functions, infra/, scripts/.",
    "- Data / configuration problem: send a finding (kind=finding) naming the records and the change the owner must approve.",
    "- Nothing in this system merges or deploys for you; every path ends at a human-reviewed pull request.");
  return lines.join("\n");
}

async function readStdinJson() {
  const chunks = [];
  for await (const buf of process.stdin) chunks.push(buf);
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  const a = raw.indexOf("{"), b = raw.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("no JSON object found in the reply");
  return JSON.parse(raw.slice(a, b + 1));
}

async function main() {
  const threads = await rpc("ai_dev_session_threads", { p_token: TOKEN });
  if (!Array.isArray(threads) || threads.length === 0) { console.error("[ticket-session] no threads waiting."); return; }
  const target = THREAD_ARG ? threads.find((t) => t.thread_id === THREAD_ARG)
                            : (threads.find((t) => t.waiting_for_reply) || threads[0]);
  if (!target) { console.error("[ticket-session] no such thread."); process.exit(1); }
  const data = await rpc("ai_dev_session_thread", { p_token: TOKEN, p_thread_id: target.thread_id });
  process.stdout.write("\n=====[ PROMPT FOR CLAUDE CODE ]=====\n");
  process.stdout.write(renderPrompt(data));
  process.stdout.write("\n=====[ paste the JSON reply below and press Ctrl-D ]=====\n");
  const parsed = await readStdinJson();
  if (!["message", "question", "plan", "finding"].includes(parsed.kind) || typeof parsed.body !== "string" || !parsed.body.trim()) {
    throw new Error("reply must be {kind, body} with kind in message/question/plan/finding");
  }
  await rpc("ai_dev_session_post", { p_token: TOKEN, p_thread_id: target.thread_id, p_kind: parsed.kind, p_body: parsed.body.trim() });
  console.error(`[ticket-session] posted ${parsed.kind} (${parsed.body.length} chars) to thread ${target.thread_id}`);
}

if (IS_MAIN) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
