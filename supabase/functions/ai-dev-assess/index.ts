// ai-dev-assess - the dispatcher that turns eligible support tickets into ASSESSMENT assignments on GitHub, with no
// administrator in the loop. Called by the pg_cron job 'ai-dev-assess-tickets' (registered INACTIVE by the migration) with the
// scheduler token in the body; it can also be run by hand with the same body.
//
//   POST { cron_token: "<the timesheet_cron_token Vault secret>", limit?: 1..5 }
//
// WHAT IT MAY DO. Read the candidate tickets the database offers (eligibility, the daily cap and the dedupe are all decided in
// SQL), build the redacted assessment issue with the SAME code path an administrator's assignment uses, scan it fail-closed,
// and create the issue. It cannot implement, merge, deploy, or widen anyone's access, and an assessment changes no file.
//
// Deploy by hand WITHOUT Supabase JWT verification (pg_cron sends no Authorization header):
//   supabase functions deploy ai-dev-assess --no-verify-jwt
// Secrets: CRON_TOKEN (same value as the Vault secret 'timesheet_cron_token'), GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID,
// GITHUB_APP_PRIVATE_KEY. SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided. There is NO Anthropic credential here.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { handleAssess } from "../_shared/githubHandoffHandlers.ts";
import { installationToken, ensureLabels, findIssueByRef, createIssue } from "../_shared/githubApp.ts";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const secret = Deno.env.get("CRON_TOKEN");
  if (!secret) return json(500, { error: "server_misconfigured_no_cron_token" });
  let input: any; try { input = await req.json(); } catch { return json(400, { error: "JSON body required" }); }
  const given = String(input?.cron_token ?? "");
  // Constant-time-ish compare on equal-length strings; a wrong or missing token says nothing about why.
  if (given.length !== secret.length || !given.split("").every((c, i) => c === secret[i])) return json(401, { error: "unauthorized" });

  const svc = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const rpc = async (fn: string, args: Record<string, unknown> = {}) => {
    const { data, error } = await svc.rpc(fn, args);
    if (error) { console.error(fn, "failed", error.code); throw error; }
    return data;
  };
  let token: string | null = null;
  const gtoken = async () => (token ??= await installationToken(fetch, Deno.env.get("GITHUB_APP_ID") ?? "", (Deno.env.get("GITHUB_APP_PRIVATE_KEY") ?? "").replace(/\\n/g, "\n"), Deno.env.get("GITHUB_APP_INSTALLATION_ID") ?? ""));

  try {
    const r = await handleAssess({
      candidates: (limit) => rpc("ai_dev_assess_candidates", { p_limit: limit }),
      prepare: (ticketId) => rpc("ai_dev_assess_prepare", { p_ticket_id: ticketId }),
      reserve: (threadId, sha) => rpc("ai_dev_assess_reserve", { p_thread_id: threadId, p_body_sha256: sha }),
      block: async (threadId, reason) => { await rpc("ai_dev_assess_block", { p_thread_id: threadId, p_reason: reason }); },
      residentNames: async () => (await rpc("ai_dev_gh_resident_names")) as string[],
      linkForSend: (id) => rpc("ai_dev_gh_link_for_send", { p_link_id: id }),
      claimCreate: async (id) => (await rpc("ai_dev_gh_claim_create", { p_link_id: id })) === true,
      markSent: async (id, n, u) => { await rpc("ai_dev_gh_mark_sent", { p_link_id: id, p_issue_number: n, p_issue_url: u }); },
      markFailed: async (id, why) => { await rpc("ai_dev_gh_mark_failed", { p_link_id: id, p_reason: why }); },
      gh: {
        ensureLabels: async () => ensureLabels(fetch, await gtoken()),
        findIssueByRef: async (ref) => findIssueByRef(fetch, await gtoken(), ref),
        createIssue: async (t, b, l) => createIssue(fetch, await gtoken(), t, b, l),
      },
    }, input);
    return json(r.status, r.body);
  } catch (e) {
    console.error("ai-dev-assess failed", String((e as Error)?.message ?? e).slice(0, 200));
    return json(500, { error: "unexpected failure; nothing was dispatched" });
  }
});
