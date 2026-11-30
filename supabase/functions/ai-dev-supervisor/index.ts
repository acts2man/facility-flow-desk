// An independent (browser-free) observer for CRM engineering assignments.
// It reconciles GitHub's verified facts back into the existing event reducer.
// It can retire the first unacknowledged assessment so the existing dispatcher retries it.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { installationToken, readIssueEvents, readIssueComments, readPullsForRef, readCheckRuns } from "../_shared/githubApp.ts";
import { canRetryAssessment, retryAssessment } from "../_shared/assessmentRetry.ts";
import { summarizeEvent, REPO } from "../_shared/githubHandoff.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  let input: any;
  try { input = await req.json(); } catch { return json(400, { error: "JSON required" }); }
  const secret = Deno.env.get("CRON_TOKEN") ?? "";
  const supplied = typeof input?.cron_token === "string" ? input.cron_token : "";
  // No browser credentials; scheduler authentication happens before a service client exists.
  if (!secret || secret.length < 24) return json(503, { error: "scheduler token missing" });
  if (supplied.length !== secret.length) return json(401, { error: "unauthorized" });
  let mismatch = 0;
  for (let i = 0; i < secret.length; i++) mismatch |= secret.charCodeAt(i) ^ supplied.charCodeAt(i);
  if (mismatch !== 0) return json(401, { error: "unauthorized" });
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !service) return json(503, { error: "database unavailable" });
  const db = createClient(url, service, { auth: { persistSession: false } });
  const rpc = async (name: string, args: Record<string, unknown> = {}) => {
    const { data, error } = await db.rpc(name, args);
    if (error) throw error;
    return data;
  };

  const { data: config, error: configError } = await db.from("ai_developer_github_config")
    .select("enabled,assess_enabled,agent_logins").limit(1).maybeSingle();
  if (configError || !config?.enabled) return json(503, { error: "GitHub supervision disabled" });
  const allowed = new Set((Array.isArray(config.agent_logins) ? config.agent_logins : [])
    .filter((v: unknown) => typeof v === "string")
    .map((v: string) => v.toLowerCase()));
  if (!allowed.size) return json(503, { error: "agent identity missing" });
  const candidates = await rpc("ai_dev_supervisor_candidates", { p_limit: 5 });
  if (!Array.isArray(candidates) || candidates.length === 0) return json(200, { checked: 0, recovered: 0, errors: 0 });
  let token: string;
  try {
    token = await installationToken(fetch, Deno.env.get("GITHUB_APP_ID") ?? "",
      (Deno.env.get("GITHUB_APP_PRIVATE_KEY") ?? "").replace(/\\n/g, "\n"),
      Deno.env.get("GITHUB_APP_INSTALLATION_ID") ?? "");
  } catch {
    return json(503, { error: "GitHub App unavailable" });
  }
  let checked = 0, recovered = 0, errors = 0;
  const outcomes: Array<{ issue: number; outcome: string }> = [];
  for (const candidate of candidates.slice(0, 5)) {
    const link = candidate?.link_id, issue = Number(candidate?.issue_number);
    if (!/^[0-9a-f-]{36}$/.test(String(link)) || !Number.isSafeInteger(issue) || issue < 1) continue;
    let claimed = false;
    try { claimed = (await rpc("ai_dev_supervisor_claim", { p_link_id: link })) === true; }
    catch { errors++; continue; }
    if (!claimed) continue;
    checked++;
    let outcome = "no_change";
    try {
      // The reducer enforces trusted senders, the issue/ref mapping, rank order,
      // and idempotent GitHub event/comment IDs. We never overwrite the events.
      let changed = 0;
      const events = await readIssueEvents(fetch, token, issue);
      for (const ev of events) {
        const kind = ev.event === "labeled" ? "issue_label"
          : ev.event === "closed" ? "issue_closed" : "issue_reopened";
        const payload = { kind, sender: ev.actor, issue_number: issue,
          ...(ev.label ? { label: ev.label } : {}) };
        const result = await rpc("ai_dev_gh_apply_event", {
          p_delivery: `super:i${issue}:e${ev.id}`, p_event: "issues",
          p_action: ev.event, p_summary: payload,
        });
        if (result?.applied) changed++;
      }
      const comments = await readIssueComments(fetch, token, issue);
      for (const comment of comments) {
        if (!allowed.has(comment.author.toLowerCase()) || comment.body.length > 20000) continue;
        const event = summarizeEvent("issue_comment", {
          action: "created", repository: { full_name: REPO },
          sender: { login: comment.author }, issue: { number: issue },
          comment: { id: comment.id, body: comment.body },
        });
        if ("ignore" in event || event.kind !== "issue_comment" || !event.comment_kind) continue;
        const result = await rpc("ai_dev_gh_apply_event", {
          // Stable delivery IDs prevent repeated replay from inflating the event ledger.
          // The separate repair handles comments an earlier webhook imported incompletely.
          p_delivery: `super:i${issue}:c${comment.id}`,
          p_event: "issue_comment", p_action: "created", p_summary: event,
        });
        if (result?.applied) changed++;
        if (event.comment_kind === "assessment") {
          const repair = await rpc("ai_dev_recover_assessment", {
            p_issue_number: issue, p_comment_id: comment.id,
            p_comment_text: comment.body,
          });
          if (repair?.recovered) { changed++; recovered++; }
        }
      }

      // PR and check reconciliation is read-only; matching ref is retrieved
      // from the authoritative CRM link, not invented from GitHub text.
      const refData = await rpc("ai_dev_gh_link_for_send", { p_link_id: link });
      const ref = refData?.ref;
      if (typeof ref === "string" && /^[0-9a-f-]{36}$/.test(ref)) {
        const prs = await readPullsForRef(fetch, token, ref);
        for (const pr of prs) {
          const event = {
            kind: "pr", sender: pr.author, pr_number: pr.number,
            pr_url: pr.html_url, pr_draft: pr.draft, pr_merged: pr.merged,
            pr_state: pr.state, pr_head_sha: pr.head_sha, pr_ref: ref,
          };
          const result = await rpc("ai_dev_gh_apply_event", {
            p_delivery: `super:p${pr.number}:${pr.head_sha.slice(0,12)}:${pr.state}${pr.merged?"m":""}`,
            p_event: "pull_request", p_action: "synchronize", p_summary: event,
          });
          if (result?.applied) changed++;
          const checks = await readCheckRuns(fetch, token, pr.head_sha);
          for (const check of checks.filter(c=>c.status==="completed")) {
            const summary = summarizeEvent("check_run", {
              action: "completed", repository: { full_name: REPO },
              sender: { login: "sync" },
              check_run: { name: check.name, status: check.status,
                conclusion: check.conclusion, head_sha: pr.head_sha,
                app: check.app ? { slug: check.app } : null },
            });
            if ("ignore" in summary) continue;
            const result = await rpc("ai_dev_gh_apply_event", {
              p_delivery: `super:check:${pr.head_sha.slice(0,12)}:${check.name.replace(/[^a-zA-Z0-9]/g,"").slice(0,18)}`,
              p_event: "check_run", p_action: "completed", p_summary: summary,
            });
            if (result?.applied) changed++;
          }
        }
      }
      if (changed) outcome = "reconciled";
      if (!changed && config.assess_enabled && refData?.kind === "assess" && refData.seq === 1) {
        const { data: latest, error } = await db.from("ai_developer_github_link")
          .select("id,kind,status,sent_at,issue_number,pr_number")
          .eq("thread_id", refData.thread_id).order("seq", { ascending: false }).limit(1).maybeSingle();
        if (error) throw error;
        if (latest?.id === link && canRetryAssessment(latest, Date.now() - 15 * 60_000)) {
          const retired = await retryAssessment(fetch, token, issue, async actor => {
            await rpc("ai_dev_gh_apply_event", {
              p_delivery: `retry:close:${issue}`, p_event: "issues", p_action: "closed",
              p_summary: { kind: "issue_closed", sender: actor, issue_number: issue },
            });
          });
          if (retired) outcome = "reconciled";
        }
      }
    } catch (e) {
      // No resident or ticket text in logs.
      console.error("supervisor error", issue, String((e as Error)?.message ?? e).slice(0,90));
      outcome = "github_error";
      errors++;
    }
    try { await rpc("ai_dev_supervisor_finish", { p_link_id: link, p_outcome: outcome }); }
    catch { errors++; }
    outcomes.push({ issue, outcome });
  }
  return json(200, { checked, recovered, errors, outcomes });
});
