// Owner-initiated Help Ticket batch. Uses the existing fail-closed Stage B / C
// dispatcher, NOT a new engineering queue. Requires an authenticated active
// platform administrator; the service role is never exposed to the browser.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { handleAssess, handleImplementDispatch } from "../_shared/githubHandoffHandlers.ts";
import { installationToken, ensureLabels, findIssueByRef, createIssue } from "../_shared/githubApp.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { ...CORS, "Content-Type": "application/json" },
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const authorization = req.headers.get("Authorization") ?? "";
  if (!/^Bearer [A-Za-z0-9._-]{20,}$/.test(authorization)) return json(401, { error: "sign in first" });
  const url = Deno.env.get("SUPABASE_URL"), anon = Deno.env.get("SUPABASE_ANON_KEY");
  const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !secret) return json(503, { error: "dispatcher is not configured" });
  const caller = createClient(url, anon, {
    global: { headers: { Authorization: authorization } }, auth: { persistSession: false },
  });
  const { data: account, error: authError } = await caller.auth.getUser();
  if (authError || !account?.user?.id) return json(401, { error: "sign in first" });

  // This database function checks the live, active platform-admin role.
  // Never trust a supplied user id, a JWT user_metadata flag or client settings.
  const { data: config, error: configError } = await caller.rpc("ai_developer_github_get_config");
  if (configError) return json(403, { error: "active platform administrator required" });
  if (!config?.enabled) return json(409, { error: "GitHub engineering handoff is switched off" });

  let body: any;
  try { body = await req.json(); } catch { return json(400, { error: "JSON body required" }); }
  if (!body || body.action !== "run_eligible_tickets") return json(400, { error: "unknown action" });
  // Fixed bounds are deliberately much smaller than the per-day SQL caps.
  const assessLimit = Math.min(3, Math.max(1, Number.isInteger(body.assess_limit) ? body.assess_limit : 2));
  const implementLimit = Math.min(2, Math.max(0, Number.isInteger(body.implement_limit) ? body.implement_limit : 1));

  const svc = createClient(url, secret, { auth: { persistSession: false } });
  const rpc = async (fn: string, args: Record<string, unknown> = {}) => {
    const { data, error } = await svc.rpc(fn, args);
    if (error) throw error;
    return data;
  };
  let token: string | null = null;
  const ghToken = async () => token ??= await installationToken(
    fetch, Deno.env.get("GITHUB_APP_ID") ?? "",
    (Deno.env.get("GITHUB_APP_PRIVATE_KEY") ?? "").replace(/\\n/g, "\n"),
    Deno.env.get("GITHUB_APP_INSTALLATION_ID") ?? "",
  );
  const shared = {
    residentNames: async () => (await rpc("ai_dev_gh_resident_names")) as string[],
    block: async (threadId: string, reason: string) => { await rpc("ai_dev_assess_block", { p_thread_id: threadId, p_reason: reason }); },
    linkForSend: (id: string) => rpc("ai_dev_gh_link_for_send", { p_link_id: id }),
    claimCreate: async (id: string) => (await rpc("ai_dev_gh_claim_create", { p_link_id: id })) === true,
    markSent: async (id: string, n: number, u: string) => {
      await rpc("ai_dev_gh_mark_sent", { p_link_id: id, p_issue_number: n, p_issue_url: u });
    },
    markFailed: async (id: string, why: string) => {
      await rpc("ai_dev_gh_mark_failed", { p_link_id: id, p_reason: why });
    },
    gh: {
      ensureLabels: async () => ensureLabels(fetch, await ghToken()),
      findIssueByRef: async (ref: string) => findIssueByRef(fetch, await ghToken(), ref),
      createIssue: async (title: string, issueBody: string, labels: string[]) =>
        createIssue(fetch, await ghToken(), title, issueBody, labels),
    },
  };

  try {
    const assessment = await handleAssess({
      ...shared,
      candidates: (limit: number) => rpc("ai_dev_assess_candidates", { p_limit: limit }),
      prepare: (ticketId: string) => rpc("ai_dev_assess_prepare", { p_ticket_id: ticketId }),
      reserve: (threadId: string, hash: string) => rpc("ai_dev_assess_reserve", {
        p_thread_id: threadId, p_body_sha256: hash,
      }),
    }, { limit: assessLimit });

    // Implementation eligibility is decided by the database's own switch,
    // protected-area policy, acceptance criteria and daily cap.
    const implementation = implementLimit === 0
      ? { status: 200, body: { dispatched: 0, considered: 0, reason: "implementation was not requested" } }
      : await handleImplementDispatch({
        ...shared,
        candidates: (limit: number) => rpc("ai_dev_implement_candidates", { p_limit: limit }),
        prepare: (threadId: string) => rpc("ai_dev_implement_prepare", { p_thread_id: threadId }),
        reserve: (threadId: string, hash: string) => rpc("ai_dev_implement_reserve", {
          p_thread_id: threadId, p_body_sha256: hash,
        }),
      }, { limit: implementLimit });

    return json(assessment.status === 200 && implementation.status === 200 ? 200 : 409, {
      assess: assessment.body, implement: implementation.body,
      note: "Issues were handed to Claude Code. Completion is asynchronous and must be verified from GitHub results.",
    });
  } catch (e) {
    console.error("ai-dev-run-tickets failed", String((e as Error)?.message ?? e).slice(0, 120));
    return json(500, { error: "Ticket run stopped. Check the AI Developer queue for existing assignments; retry is deduplicated." });
  }
});
