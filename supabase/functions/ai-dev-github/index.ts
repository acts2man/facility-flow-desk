// ai-dev-github - the administrator's side of the CRM -> GitHub engineering handoff.
//   POST { action: "preview" | "send" | "refresh" | "retry_assessment", thread_id, kind?, report_text?, approval_sha256? }
//
// Security shape (docs/agent/CLAUDE_CODE_SCHEDULED_TASK.md):
//   * The caller's own Supabase session JWT is used for every authorisation question (the database proves "active platform administrator who owns
//     this thread"); the service role is used only for resident-name look-ups, recording the created issue, and replaying GitHub facts.
//   * The only credentials here are the CRM GitHub App's (id, installation id, private key). There is NO Anthropic credential of any kind.
//   * Deploy by hand with JWT verification ON (this function is not declared in supabase/config.toml, so merging does not deploy it):
//       supabase functions deploy ai-dev-github
//   * Secrets: GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY (PEM). SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY are provided.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { canRetryAssessment, retryAssessment } from "../_shared/assessmentRetry.ts";
import { handlePreview, handleSend, handleRefresh } from "../_shared/githubHandoffHandlers.ts";
import { installationToken, ensureLabels, findIssueByRef, createIssue, readIssueEvents, readIssueComments, readPullsForRef, readCheckRuns } from "../_shared/githubApp.ts";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const auth = req.headers.get("authorization") ?? "";
  if (!/^Bearer [A-Za-z0-9._-]{20,}$/.test(auth)) return json(401, { error: "sign in first" });
  const url = Deno.env.get("SUPABASE_URL")!, anon = Deno.env.get("SUPABASE_ANON_KEY")!, service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const user = createClient(url, anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: who, error: whoErr } = await user.auth.getUser();
  if (whoErr || !who?.user?.id) return json(401, { error: "sign in first" });
  const svc = createClient(url, service, { auth: { persistSession: false } });
  let input: any; try { input = await req.json(); } catch { return json(400, { error: "JSON body required" }); }

  const rpc = async (c: typeof user, fn: string, args: Record<string, unknown>) => { const { data, error } = await c.rpc(fn, args); if (error) throw error; return data; };
  let token: string | null = null;
  const gtoken = async () => (token ??= await installationToken(fetch, Deno.env.get("GITHUB_APP_ID") ?? "", (Deno.env.get("GITHUB_APP_PRIVATE_KEY") ?? "").replace(/\\n/g, "\n"), Deno.env.get("GITHUB_APP_INSTALLATION_ID") ?? ""));
  const prepare = (t: string, k: string) => rpc(user, "ai_developer_github_prepare", { p_thread_id: t, p_kind: k });
  const residentNames = async () => (await rpc(svc, "ai_dev_gh_resident_names", {})) as string[];
  const applyEvent = (d: string, e: string, a: string, s: Record<string, unknown>) => rpc(svc, "ai_dev_gh_apply_event", { p_delivery: d, p_event: e, p_action: a, p_summary: s });

  const refreshDeps = {
    status: (t: string) => rpc(user, "ai_developer_github_status", { p_thread_id: t }),
    getLinkRef: async (id: string) => (await rpc(svc, "ai_dev_gh_link_for_send", { p_link_id: id })).ref as string,
    gh: {
      issueEvents: async (n: number) => readIssueEvents(fetch, await gtoken(), n),
      issueComments: async (n: number) => readIssueComments(fetch, await gtoken(), n),
      pullsForRef: async (ref: string) => readPullsForRef(fetch, await gtoken(), ref),
      checkRuns: async (sha: string) => readCheckRuns(fetch, await gtoken(), sha),
    },
    applyEvent,
  };

  try {
    if (input?.action === "preview") { const r = await handlePreview({ prepare, residentNames }, input); return json(r.status, r.body); }
    if (input?.action === "send") {
      const r = await handleSend({
        prepare, residentNames,
        reserve: (t, k, sha, rel) => rpc(user, "ai_developer_github_reserve", { p_thread_id: t, p_kind: k, p_body_sha256: sha, p_release_auto: rel === true }),
        linkForSend: (id) => rpc(svc, "ai_dev_gh_link_for_send", { p_link_id: id }),
        gh: {
          ensureLabels: async () => ensureLabels(fetch, await gtoken()),
          findIssueByRef: async (ref) => findIssueByRef(fetch, await gtoken(), ref),
          createIssue: async (t, b, l) => createIssue(fetch, await gtoken(), t, b, l),
        },
        markSent: async (id, n, u) => { await rpc(svc, "ai_dev_gh_mark_sent", { p_link_id: id, p_issue_number: n, p_issue_url: u }); },
        afterSent: async (threadId: string) => { await handleRefresh(refreshDeps, { thread_id: threadId }); },   // replays anything GitHub sent before the issue number was recorded
        claimCreate: async (id) => (await rpc(svc, "ai_dev_gh_claim_create", { p_link_id: id })) === true,
        markFailed: async (id, why) => { await rpc(svc, "ai_dev_gh_mark_failed", { p_link_id: id, p_reason: why }); },
      }, input);
      return json(r.status, r.body);
    }
    if (input?.action === "refresh") { const r = await handleRefresh(refreshDeps, input); return json(r.status, r.body); }
    if (input?.action === "retry_assessment") {
      const result = await handleRefresh(refreshDeps, input);
      if (result.status !== 200) return json(result.status, result.body);
      const links = await refreshDeps.status(input.thread_id);
      const latest = Array.isArray(links) ? links[0] : null;
      if (!latest || latest.id !== input.link_id || !canRetryAssessment(latest)) {
        return json(409, { error: "The assignment changed or is no longer eligible for retry. Check its latest status." });
      }
      const { data: settings, error } = await svc.from("ai_developer_github_config").select("enabled,assess_enabled").single();
      if (error || !settings?.enabled || !settings?.assess_enabled) {
        return json(409, { error: "Enable GitHub handoff and ticket assessment in AI Developer settings before retrying." });
      }
      const retired = await retryAssessment(fetch, await gtoken(), latest.issue_number, actor =>
        applyEvent(`retry:close:${latest.issue_number}`, "issues", "closed",
          { kind: "issue_closed", sender: actor, issue_number: latest.issue_number }));
      if (!retired) return json(409, { error: "The issue has activity or other labels. Check GitHub and review the engineering thread before retrying." });
      const updated = await refreshDeps.status(input.thread_id);
      const previous = Array.isArray(updated) && updated.find(l => l.id === latest.id);
      if (previous?.status !== "closed") {
        return json(409, { error: "The previous issue closed on GitHub but its CRM status changed. Review the engineering thread before retrying." });
      }
      return json(200, { message: "The previous assignment was closed. The next dispatcher pass can send a fresh assessment." });
    }
    return json(400, { error: "action must be preview, send, refresh or retry_assessment" });
  } catch (e) {
    console.error("ai-dev-github failed", String((e as Error)?.message ?? e).slice(0, 200));
    return json(500, { error: input?.action === "retry_assessment"
      ? "Could not confirm the retry. Check GitHub before attempting it again." : "unexpected handoff failure" });
  }
});
