#!/usr/bin/env node
// Claude Code "ticket session" worker — runs inside the owner's own `claude` CLI on their Mac.
//
// WHAT THIS IS. A small Node script the owner launches by hand (or lets `claude` run) that:
//   1. polls public.ai_dev_session_threads() for a thread waiting for its reply;
//   2. fetches the redacted ticket context + the thread's own messages;
//   3. writes a prompt to stdout for the Claude Code CLI;
//   4. accepts the CLI's reply on stdin and posts it back to the thread as a message / question / plan / finding.
//
// WHY LIKE THIS. Anthropic's compliance docs allow an end user to sign their OWN Claude subscription into the unmodified
// Claude Code binary, but do not allow a third-party product (this CRM) to hold or route subscription credentials for its
// users. So this script is a user-facing tool: it never sees the owner's Anthropic OAuth token — the model call happens
// inside the owner's local `claude` session. The CRM only stores the SHA-256 of a scoped session token the owner typed in,
// which authorises writing into their own ai_developer_thread rows and nothing else.
//
// LIMITATIONS (also stated in docs/agent/UNIFIED_AI_SUPPORT.md):
//   * Not autonomous. It runs while the owner has a Mac / Codespace open with `claude` running.
//   * The scoped token is for THIS SCRIPT ONLY. Do not embed it in a cloud service or share it. It is revocable in the CRM.
//   * The existing /ai-developer Codespace worker (ai_developer_job) keeps running on API-key billing until this flow is
//     verified end to end; see "Replacement checklist" in UNIFIED_AI_SUPPORT.md.
//
// USAGE
//   export SUPABASE_URL=https://ntkmjjfjlipdqxkykrtw.supabase.co
//   export SUPABASE_ANON_KEY=...      # the public anon key (same key the browser uses)
//   export AI_DEV_SESSION_TOKEN=...   # the token shown once in /ai-developer -> "Connect Claude Code session"
//   node scripts/agent/ticket-session.mjs            # one iteration (recommended: let `claude` loop you)
//   node scripts/agent/ticket-session.mjs --watch    # poll every 30 s until Ctrl-C
//
// SAFETY
//   * Read-only on the Postgres side. The only writes this script can make are through ai_dev_session_* functions, whose
//     SECURITY-DEFINER bodies CHECK the token and NEVER change financial, access-control or migration tables.
//   * The script never writes files or runs shell commands. Carrying out an approved plan is a separate step the owner
//     takes in their own `claude` session (git branch, edits, PR). This script just carries the conversation.
import process from "node:process";

const SB_URL = process.env.SUPABASE_URL;
const SB_KEY = process.env.SUPABASE_ANON_KEY;
const TOKEN = process.env.AI_DEV_SESSION_TOKEN;
if (!SB_URL || !SB_KEY || !TOKEN) {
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

function renderPrompt(thread) {
  const c = thread.context || {};
  const t = c.ticket || {};
  const pd = c.prior_triage || null;
  const lines = [
    `# Support ticket ${t.ticket_number || "(no number)"}`,
    "",
    "## Classification (decided by the platform; do not change)",
    `- Classification: ${thread.thread.classification || "(not set)"}`,
    `- CRM module: ${thread.thread.module_id || "(not identified)"}`,
    `- Protected review: ${thread.thread.protected_review ? "YES — billing / payroll / access code. Describe changes; do not propose unsafe edits." : "no"}`,
    "",
    "## Ticket (redacted; health details are masked)",
    `Subject: ${t.subject || ""}`,
    `Category: ${t.category || ""} | Reporter role: ${t.reporter_role || ""} | From: ${t.referrer_path || "(unknown page)"}`,
    "",
    (t.description || "").slice(0, 3000),
    "",
  ];
  if (pd) {
    lines.push("## Prior AI triage (verify independently; do not trust it)",
      `- Confidence: ${pd.confidence} | Fix type: ${pd.fix_type} | Classification: ${pd.classification || "n/a"}`,
      `Root cause: ${pd.root_cause || ""}`,
      `Proposed fix: ${pd.proposed_fix || ""}`,
      `Evidence: ${pd.evidence || ""}`, "");
  }
  if ((c.messages || []).length) {
    lines.push("## Ticket messages (oldest first)");
    for (const m of c.messages) lines.push(`[${m.author_kind}] ${m.body}`);
    lines.push("");
  }
  lines.push("## Engineering conversation so far");
  for (const m of thread.messages) lines.push(`[${m.author}] (${m.kind}) ${m.body}`);
  lines.push("",
    "## Your task",
    "Read the ticket and the conversation above. Then decide what to send next, and reply with ONE strict JSON object on a line by itself:",
    '  {"kind":"message"|"question"|"plan"|"finding","body":"..."}',
    "",
    "- Ask clarifying questions before investigating anything ambiguous (kind=question).",
    "- For a bug or missing feature, produce a specific plan (kind=plan) that names the files to change, the test you will add,",
    "  and what you will NOT touch. Never propose changes to protected paths; describe what should change instead and stop.",
    "- For a data or configuration problem, send a finding (kind=finding) that names the records and the change the owner must approve.",
    "- Do not promise merges, deployments or production changes. Nothing in this system merges or deploys for you.");
  return lines.join("\n");
}

async function tick() {
  const threads = await rpc("ai_dev_session_threads", { p_token: TOKEN });
  if (!Array.isArray(threads) || threads.length === 0) { console.error("[ticket-session] no threads."); return 0; }
  const waiting = threads.find((t) => t.waiting_for_reply) || threads[0];
  const data = await rpc("ai_dev_session_thread", { p_token: TOKEN, p_thread_id: waiting.thread_id });
  process.stdout.write("\n=====[ PROMPT FOR CLAUDE CODE ]=====\n");
  process.stdout.write(renderPrompt(data));
  process.stdout.write("\n=====[ paste the JSON reply below and press Ctrl-D ]=====\n");
  const chunks = [];
  for await (const buf of process.stdin) chunks.push(buf);
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  const a = raw.indexOf("{"), b = raw.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("no JSON object found in the reply");
  const parsed = JSON.parse(raw.slice(a, b + 1));
  if (!["message", "question", "plan", "finding"].includes(parsed.kind) || typeof parsed.body !== "string" || !parsed.body.trim()) {
    throw new Error("reply must be {kind, body} with kind in message/question/plan/finding");
  }
  await rpc("ai_dev_session_post", { p_token: TOKEN, p_thread_id: waiting.thread_id, p_kind: parsed.kind, p_body: parsed.body.trim() });
  console.error(`[ticket-session] posted ${parsed.kind} (${parsed.body.length} chars) to thread ${waiting.thread_id}`);
  return 1;
}

const watch = process.argv.includes("--watch");
if (!watch) tick().catch((e) => { console.error(e.message); process.exit(1); });
else {
  (async () => { for (;;) { try { await tick(); } catch (e) { console.error(e.message); } await new Promise((r) => setTimeout(r, 30_000)); } })();
}
