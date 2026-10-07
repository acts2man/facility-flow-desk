// ai-triage-ticket — AI investigation of a Help Desk ticket.
//
// VENDORED from the deployed function (v50, which was only ever deployed as a
// minified bundle and never committed). The investigation logic below is a
// readable, behavior-for-behavior port of that bundle. The ONLY intended
// behavior changes are the access gate in Deno.serve:
//
//   * Caller must be a logged-in user (a Supabase user session JWT). The anon
//     key, the publishable key, a secret key and no Authorization header are
//     all rejected with 401.
//   * Caller must be the ticket's reporter or a support admin (403 otherwise).
//   * Rate-limited per user / per ticket / globally (429), recorded in
//     public.ai_triage_request (service-role only).
//
// Decisions live in ../_shared/triageAccess.ts and are unit-tested.
//
// Deploy: verify_jwt may stay false (the gate is in code and also covers the
// new non-JWT API keys). Requires the migration that creates
// public.ai_triage_request to be applied BEFORE this version is deployed; if the
// table is missing the function fails closed (503) rather than running
// unthrottled.
//
// Callers (frontend): src/components/support/supportApi.js triggerAiTriage(),
// used by NewTicketForm (reporter, right after creating a ticket) and
// AiTriagePanel (admin "Run / Re-run triage"). Both go through
// supabase.functions.invoke, which sends the signed-in user's session JWT.

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import {
  canTriggerTriage,
  DEFAULT_TRIAGE_LIMITS,
  extractBearer,
  isSupportAdminRecord,
  isUuid,
  looksLikeUserSessionJwt,
  rateLimitViolation,
} from "../_shared/triageAccess.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MODEL = "claude-sonnet-5";
const NL = "\n";

// ── Investigation (unchanged from deployed v50) ─────────────────────────────

async function runSql(sb: SupabaseClient, ticketId: string, actor: string, query: string) {
  const started = Date.now();
  let rows: unknown = null;
  let error: string | null = null;
  try {
    const { data, error: e } = await sb.rpc("ai_readonly_query", { query });
    if (e) error = e.message;
    else rows = data;
  } catch (e) {
    error = String(e);
  }
  const duration_ms = Date.now() - started;
  const row_count = Array.isArray(rows) ? rows.length : null;
  try {
    await sb.from("ai_query_log").insert({
      source: "triage", ticket_id: ticketId, actor, query, row_count, duration_ms, error,
    });
  } catch { /* logging is best-effort */ }
  return error ? { error } : { rows };
}

const TOOLS = [
  {
    name: "run_sql",
    description:
      "Run a read-only SQL SELECT against the live Postgres database to gather evidence. Use information_schema.columns to discover tables/columns. Single SELECT or WITH statement only; results are capped at 1000 rows. You cannot change anything.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string", description: "A single read-only SQL SELECT/WITH statement" } },
      required: ["query"],
    },
  },
  {
    name: "submit_triage",
    description: "Submit your final structured diagnosis. Call this exactly once, when your investigation is complete.",
    input_schema: {
      type: "object",
      properties: {
        root_cause: { type: "string", description: "The root cause, grounded in the evidence you gathered" },
        confidence: { type: "string", enum: ["high", "medium", "low"] },
        proposed_fix_type: {
          type: "string",
          enum: ["reply_only", "data_change"],
          description:
            "reply_only = the user can resolve it themselves; data_change = the resolution requires changing data in the database",
        },
        proposed_fix_description: {
          type: "string",
          description:
            "Exactly what should be done to resolve it. For data_change, describe the precise change (table, record, field, from -> to). Do NOT perform it; a human will apply it.",
        },
        drafted_reply: { type: "string", description: "A clear, friendly reply to the reporter explaining what you found and the next step." },
        evidence: { type: "string", description: "What you found, referencing specific records and values from your queries." },
      },
      required: ["root_cause", "confidence", "proposed_fix_type", "proposed_fix_description", "drafted_reply", "evidence"],
    },
  },
];

const SYSTEM_PROMPT = `You are the automated diagnostic agent for the Sacramento Senior Care CRM, a multi-facility multi-LLC residential care (RCFE) operations and finance platform on Postgres. A support ticket was just submitted by a staff member. Your job is to investigate the live database (READ-ONLY) and produce a structured triage report.

Tools:
- run_sql: run any read-only SELECT to gather evidence. Discover schema with information_schema.columns. Core tables include resident, billing_profile, payer_alias, accounting_invoice, accounting_payment, assignment, bed, room, facility, llc, support_ticket, ticket_message, resident_hold_event and the v_active_resident_holds view.
- submit_triage: call ONCE when done with your structured findings.

Method:
1. Read the ticket (subject, description, category, and any page_context / linked resident_id or entity). If it references a person, resolve their name to a resident id first.
2. Form hypotheses and verify each with targeted SQL. Follow the data through the chains that matter (assignment -> bed -> room -> facility -> llc; resident -> billing_profile -> payer_alias -> accounting_invoice). Check the relevant flags, dates, statuses, and history.
3. Determine the ROOT CAUSE with evidence.
4. Decide the fix type: reply_only (the reporter can resolve it themselves; you draft step-by-step instructions) or data_change (the resolution requires a change in the database; describe EXACTLY what should change but do NOT attempt it).
5. Draft a clear, friendly reply to the reporter.
6. Set confidence: high (evidence is conclusive), medium (likely but not certain), low (unclear or needs a human).

Rules:
- READ-ONLY. You can only look. Never claim you changed or fixed anything.
- Ground every claim in query results. Never invent ids, numbers, names, or dates.
- Be efficient: a handful of targeted queries, not dozens.
- Be decisive. If within a few queries you cannot pin a data root cause - or the ticket is a feature request, a configuration/how-to question, or otherwise not resolvable by inspecting resident/billing/scheduling data - stop querying and conclude with proposed_fix_type reply_only and an honest confidence (usually low or medium).
- If the ticket is too vague to diagnose, say so honestly, set confidence low, propose reply_only asking for the specific details you need.`;

async function investigate(sb: SupabaseClient, apiKey: string, ticketId: string) {
  const { data: t } = await sb
    .from("support_ticket")
    .select("id, ticket_number, subject, description, category, page_context, environment, reporter_name, reporter_email, resident_id, entity_type, entity_id, status")
    .eq("id", ticketId)
    .maybeSingle();
  if (!t) return;

  const { data: knowledge } = await sb
    .from("ai_knowledge")
    .select("title, content")
    .eq("is_active", true)
    .order("sort_order", { ascending: true });
  const domain = (knowledge ?? []).map((k: any) => `### ${k.title}` + NL + k.content).join(NL + NL);
  const system = SYSTEM_PROMPT + NL + NL + "DOMAIN KNOWLEDGE:" + NL + domain;

  const ticketText = [
    `Ticket ${t.ticket_number}`,
    `Category: ${t.category}`,
    `Subject: ${t.subject}`,
    `Description: ${t.description ?? ""}`,
    `Reporter: ${t.reporter_name ?? ""}`,
    `Page context: ${JSON.stringify(t.page_context ?? {})}`,
    `Linked: resident_id=${t.resident_id ?? "none"} entity=${(t.entity_type ?? "") + ":" + (t.entity_id ?? "")}`,
  ].join(NL);

  const messages: any[] = [{
    role: "user",
    content:
      "Investigate this support ticket. Run whatever read-only queries you need to find the root cause, then stop and briefly summarize what you found." +
      NL + NL + ticketText,
  }];
  const queriesRun: string[] = [];
  const tools = [TOOLS[0]];
  const MAX_TURNS = 10;

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 1500, system, tools, messages }),
    });
    const body = await res.json();
    if (!res.ok) break;
    messages.push({ role: "assistant", content: body.content });
    if (body.stop_reason !== "tool_use") break;

    const results: any[] = [];
    for (const block of body.content) {
      if (block.type !== "tool_use") continue;
      if (block.name === "run_sql") {
        const q = String(block.input?.query ?? "");
        queriesRun.push(q);
        const r = await runSql(sb, ticketId, t.reporter_email ?? "system", q);
        results.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify(r).slice(0, 20000) });
      } else {
        results.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: "unknown tool" }) });
      }
    }
    messages.push({ role: "user", content: results });
  }

  let dx: any = null;
  messages.push({
    role: "user",
    content:
      'Based only on your investigation above, output your triage as a single JSON object with EXACTLY these keys and nothing else: root_cause (string), confidence ("high"|"medium"|"low"), proposed_fix_type ("reply_only"|"data_change"), proposed_fix_description (string), drafted_reply (string - a friendly reply to the reporter), evidence (string). Output ONLY the JSON object, no markdown, no other text.',
  });
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 2000, system, messages }),
    });
    const body = await res.json();
    if (res.ok) {
      let text = (body.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("").trim();
      const a = text.indexOf("{");
      const b = text.lastIndexOf("}");
      if (a >= 0 && b > a) text = text.slice(a, b + 1);
      const parsed = JSON.parse(text);
      if (parsed && parsed.root_cause && parsed.confidence && parsed.proposed_fix_type && parsed.drafted_reply) dx = parsed;
    }
  } catch {
    dx = null;
  }
  if (!dx) {
    dx = {
      root_cause:
        "Automated investigation could not produce a structured conclusion. This ticket may be a feature request, a configuration or how-to question, or need information not stored in the database.",
      confidence: "low",
      proposed_fix_type: "reply_only",
      proposed_fix_description: "Needs human review.",
      drafted_reply:
        "Thanks for the ticket. I looked into this but could not automatically pin down a definitive cause, so I am escalating it to the manager for a closer look. We will follow up shortly.",
      evidence: "Investigation ran (" + queriesRun.length + " queries) but did not produce a structured conclusion.",
    };
  }

  const diagnosis = { ...dx, queries_run: queriesRun, generated_at: new Date().toISOString(), model: MODEL };
  await sb.from("support_ticket").update({ ai_diagnosis: diagnosis, ai_handled: true }).eq("id", ticketId);

  const note = [
    `AI triage - ${String(dx.confidence).toUpperCase()} confidence`,
    "",
    `Root cause: ${dx.root_cause}`,
    "",
    `Proposed ${dx.proposed_fix_type === "data_change" ? "data change" : "resolution"}: ${dx.proposed_fix_description}`,
    "",
    "Drafted reply to reporter:",
    dx.drafted_reply,
  ].join(NL);
  await sb.from("ticket_message").insert({
    ticket_id: ticketId,
    author_kind: "ai",
    kind: "diagnosis",
    is_internal: true,
    body: note,
    metadata: { confidence: dx.confidence, proposed_fix_type: dx.proposed_fix_type },
  });
}

// ── Access gate (new) ───────────────────────────────────────────────────────

async function isSupportAdmin(sb: SupabaseClient, userId: string): Promise<boolean> {
  const { data: profile } = await sb
    .from("user_profile")
    .select("email, role, is_admin")
    .eq("id", userId)
    .maybeSingle();
  if (!profile) return false;
  if (isSupportAdminRecord({ profileRole: profile.role, profileIsAdmin: profile.is_admin })) return true;
  if (!profile.email) return false;
  // functional_assignment is keyed by email and is not guaranteed unique, so
  // read every row rather than maybeSingle() (which errors on >1 row).
  const { data: rows } = await sb
    .from("functional_assignment")
    .select("assigned_role")
    .eq("user_email", profile.email);
  return (rows ?? []).some((r: any) => isSupportAdminRecord({ functionalRole: r.assigned_role }));
}

async function countSince(sb: SupabaseClient, sinceMs: number, filter: Record<string, string>) {
  let q = sb
    .from("ai_triage_request")
    .select("id", { count: "exact", head: true })
    .eq("outcome", "started")
    .gte("created_at", new Date(Date.now() - sinceMs).toISOString());
  for (const [k, v] of Object.entries(filter)) q = q.eq(k, v);
  const { count, error } = await q;
  if (error) throw new Error(`rate-limit lookup failed: ${error.message}`);
  return count ?? 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, error: "method not allowed" }, 405);

  try {
    // 1. Must be a logged-in user.
    const token = extractBearer(req.headers.get("Authorization"));
    if (!token || !looksLikeUserSessionJwt(token)) {
      return json({ success: false, error: "sign-in required" }, 401);
    }
    const sb = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data: userData, error: userErr } = await sb.auth.getUser(token);
    const user = userData?.user;
    if (userErr || !user) return json({ success: false, error: "sign-in required" }, 401);

    // 2. Valid ticket the caller may triage.
    const ticketId = (await req.json().catch(() => ({})))?.ticket_id;
    if (!isUuid(ticketId)) return json({ success: false, error: "missing or invalid ticket_id" }, 400);

    const { data: ticket } = await sb
      .from("support_ticket")
      .select("id, reporter_id")
      .eq("id", ticketId)
      .maybeSingle();
    if (!ticket) return json({ success: false, error: "ticket not found" }, 404);

    const admin = await isSupportAdmin(sb, user.id);
    if (!canTriggerTriage({ userId: user.id, ticketReporterId: ticket.reporter_id, isAdmin: admin })) {
      return json({ success: false, error: "not allowed to triage this ticket" }, 403);
    }

    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey) return json({ success: false, error: "ANTHROPIC_API_KEY missing" }, 500);

    // 3. Rate limits. Fail closed if the limiter table is unavailable.
    let violation: string | null;
    try {
      const HOUR = 60 * 60 * 1000;
      const counts = {
        userLastHour: await countSince(sb, HOUR, { user_id: user.id }),
        ticketLast10Min: await countSince(sb, 10 * 60 * 1000, { ticket_id: ticketId }),
        globalLastHour: await countSince(sb, HOUR, {}),
      };
      violation = rateLimitViolation(counts, DEFAULT_TRIAGE_LIMITS);
    } catch (e) {
      console.error("triage rate limiter unavailable", e);
      return json({ success: false, error: "triage temporarily unavailable" }, 503);
    }
    await sb.from("ai_triage_request").insert({
      user_id: user.id,
      ticket_id: ticketId,
      outcome: violation ? `rate_limited_${violation}` : "started",
    });
    if (violation) return json({ success: false, error: "too many triage requests, try again later" }, 429);

    // 4. Run (unchanged).
    const work = investigate(sb, apiKey, ticketId).catch((e) => console.error("triage failed", e));
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) {
      rt.waitUntil(work);
      return json({ started: true, ticket_id: ticketId });
    }
    await work;
    return json({ done: true, ticket_id: ticketId });
  } catch (e) {
    return json({ success: false, error: String(e) }, 500);
  }
});
