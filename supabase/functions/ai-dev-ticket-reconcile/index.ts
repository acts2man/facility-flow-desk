// Reconcile full Claude Code assessment comments using the GitHub App.
// Called by a signed-in active administrator's live AI Developer dashboard.
// Service-role use is narrowly limited to verified GitHub comments and a
// service-only, idempotent database repair function.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { installationToken, readIssueComments } from "../_shared/githubApp.ts";
import { summarizeEvent, REPO } from "../_shared/githubHandoff.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { ...CORS, "Content-Type": "application/json" },
});

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const auth = req.headers.get("Authorization") ?? "";
  if (!/^Bearer [A-Za-z0-9._-]{20,}$/.test(auth)) return json(401, { error: "Sign in first" });
  let input: any;
  try { input = await req.json(); } catch { return json(400, { error: "JSON body required" }); }
  if (input?.action !== "reconcile_automatic_tickets") return json(400, { error: "Unsupported action" });
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !anon || !service) return json(503, { error: "Supabase not configured" });
  const caller = createClient(url, anon, { global: { headers: { Authorization: auth } },
    auth: { persistSession: false } });
  const { data: session, error: authError } = await caller.auth.getUser();
  if (authError || !session?.user?.id) return json(401, { error: "Sign in first" });
  const { data: config, error: accessError } = await caller.rpc("ai_developer_github_get_config");
  if (accessError) return json(403, { error: "Active platform administrator required" });
  if (!config?.enabled) return json(409, { error: "GitHub handoff disabled" });
  const allow = new Set((Array.isArray(config.agent_logins) ? config.agent_logins : [])
    .filter((s: any) => typeof s === "string").map((s: string) => s.toLowerCase()));
  if (!allow.size) return json(503, { error: "Trusted Claude Code authors not configured" });
  const { data: items, error: overviewError } = await caller.rpc("ai_developer_ticket_progress_overview");
  if (overviewError || !Array.isArray(items)) return json(503, { error: "Ticket progress unavailable" });

  // Only still-pending assessment issues. All sources are server-owned database
  // state, not a ticket number or GitHub URL supplied by the browser.
  const pending = items.filter((item: any) =>
    item?.link?.kind === "assess" && Number.isInteger(item?.link?.issue_number) &&
    ["sent", "accepted", "investigating"].includes(item.link.status) &&
    !item.assessment?.classification
  ).slice(0, 5);
  if (!pending.length) return json(200, { checked: 0, recovered: 0, note: "No missing assessments" });
  const svc = createClient(url, service, { auth: { persistSession: false } });
  let token: string;
  try {
    token = await installationToken(fetch, Deno.env.get("GITHUB_APP_ID") ?? "",
      (Deno.env.get("GITHUB_APP_PRIVATE_KEY") ?? "").replace(/\\n/g, "\n"),
      Deno.env.get("GITHUB_APP_INSTALLATION_ID") ?? "");
  } catch {
    return json(503, { error: "GitHub App authentication failed" });
  }
  let recovered = 0;
  const outcomes: { issue: number; outcome: string }[] = [];
  for (const item of pending) {
    const n = item.link.issue_number;
    try {
      const comments = await readIssueComments(fetch, token, n);
      const assessments = comments.filter(c =>
        allow.has(c.author.toLowerCase()) && c.body.startsWith("<!-- care-hub:assessment v1 ref=")
      ).slice(0, 3);
      if (!assessments.length) { outcomes.push({ issue: n, outcome: "awaiting_comment" }); continue; }
      for (const comment of assessments) {
        if (comment.body.length > 20000) {
          outcomes.push({ issue: n, outcome: "oversize_comment" });
          continue;
        }
        // The normal reducer receives the *full* comment with the correct
        // trusted GitHub sender. This recovers lost webhook deliveries.
        const summary = summarizeEvent("issue_comment", {
          action: "created", repository: { full_name: REPO },
          sender: { login: comment.author }, issue: { number: n },
          comment: { id: comment.id, body: comment.body },
        });
        if ("ignore" in summary || summary.kind !== "issue_comment" || summary.comment_kind !== "assessment") continue;
        const delivery = `reconcile:i${n}:c${comment.id}:${Date.now().toString(36)}`;
        const first = await svc.rpc("ai_dev_gh_apply_event", {
          p_delivery: delivery, p_event: "issue_comment", p_action: "created", p_summary: summary,
        });
        if (first.error) throw first.error;
        // An earlier truncated import kept the GitHub comment ID and refused
        // its JSON. The service-only repair uses that original authenticated
        // message and enforces matching issue, ref and safe assessment schema.
        const repair = await svc.rpc("ai_dev_recover_assessment", {
          p_issue_number: n, p_comment_id: comment.id, p_comment_text: comment.body,
        });
        if (repair.error) throw repair.error;
        if (repair.data?.recovered === true || first.data?.applied && first.data?.kind === "assessment") recovered++;
      }
      outcomes.push({ issue: n, outcome: "checked" });
    } catch (e) {
      console.error("assessment reconciliation failed for issue", n, String((e as Error)?.message ?? e).slice(0, 100));
      outcomes.push({ issue: n, outcome: "retry_required" });
    }
  }
  return json(200, { checked: pending.length, recovered, outcomes });
});
