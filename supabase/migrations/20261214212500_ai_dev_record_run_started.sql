-- Record "a Claude Code run started" when the care-hub:picked-up label lands.
--
-- WHY. 20261201201800 added ai_developer_github_link.run_started_at and the
-- function ai_dev_gh_mark_run_started(issue, actor) that sets it, and the
-- scheduled task's prompt adds the label care-hub:picked-up as its first act.
-- But nothing ever called that function: the webhook passes every label event
-- to ai_dev_gh_apply_event, which answers "label not tracked" for this label.
-- Measured on live 2026-12-14: 0 of 92 links in the last 30 days have
-- run_started_at set, although the agent adds the label on every run.
--
-- Effect of the gap: pickup recovery (ai_dev_pickup_recovery_candidates /
-- _record) cannot tell "the run never started" from "the run started and
-- died", so every stuck link is treated as a missed pickup, and an exhausted
-- one tells a person to check whether the task fired when it did fire.
--
-- WHAT THIS DOES. The live reducer is NOT rewritten (its live body differs
-- from the last committed copy, so re-committing it from the repository could
-- silently change behaviour). Instead it is renamed to
-- ai_dev_gh_apply_event_core, untouched, and a thin wrapper takes its name and
-- signature. The wrapper does exactly one extra thing: for an issue_label
-- summary whose label is care-hub:picked-up it calls
-- ai_dev_gh_mark_run_started(issue, sender) first, then always hands the
-- delivery to the core reducer, so its de-duplication, event log and every
-- status change are unchanged. mark_run_started already checks the sender is
-- an agent login and only stamps the first time, so a redelivery is harmless.
-- A failure to stamp never fails the webhook.
--
-- The edge function github-engineering-webhook calls ai_dev_gh_apply_event by
-- name and needs no change or deploy.
--
-- Also: live grants ai_dev_gh_mark_run_started to `authenticated`, so any
-- signed-in login could stamp a run as started by naming an agent login. It is
-- only ever called server-side, so that grant is removed (section 0B).
--
-- No billing, payroll, resident or authorization object is touched.

alter function public.ai_dev_gh_apply_event(text, text, text, jsonb)
  rename to ai_dev_gh_apply_event_core;

revoke all on function public.ai_dev_gh_apply_event_core(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.ai_dev_gh_apply_event_core(text, text, text, jsonb) to service_role;

create function public.ai_dev_gh_apply_event(
  p_delivery text,
  p_event text,
  p_action text,
  p_summary jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_issue integer;
begin
  if p_summary is not null
     and p_summary->>'kind' = 'issue_label'
     and p_summary->>'label' = 'care-hub:picked-up'
     and coalesce(p_summary->>'issue_number', '') ~ '^[0-9]{1,9}$' then
    v_issue := (p_summary->>'issue_number')::integer;
    begin
      perform public.ai_dev_gh_mark_run_started(v_issue, p_summary->>'sender');
    exception when others then
      -- Recording the start is a convenience; it must never lose the delivery.
      raise warning 'ai_dev_gh_mark_run_started failed for issue %: %', v_issue, sqlerrm;
    end;
  end if;
  return public.ai_dev_gh_apply_event_core(p_delivery, p_event, p_action, p_summary);
end;
$$;

revoke all on function public.ai_dev_gh_apply_event(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.ai_dev_gh_apply_event(text, text, text, jsonb) to service_role;

revoke all on function public.ai_dev_gh_mark_run_started(integer, text) from public, anon, authenticated;
grant execute on function public.ai_dev_gh_mark_run_started(integer, text) to service_role;
