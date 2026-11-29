-- Batch 3: take signed-out (anon) and PUBLIC access off the 9 yes/no role-helper functions that row-security rules and
-- other owner-rights functions use. Batches 1 and 2 (20261126015400, 20261126045000) deliberately left these alone.
--
-- WHY: each of the nine is SECURITY DEFINER and is executable today by a visitor with no login (anon) and by PUBLIC. None
-- is used by a signed-out caller: a read of 72 hours of API logs (2026-11-25 02:10Z .. 2026-11-28 02:09Z) shows zero
-- /rest/v1/rpc/ calls to any of them (and a positive control in each 24-hour slice proves the log query finds calls); no
-- repo code, edge function, cron job or view calls them signed-out; every policy that uses them is TO authenticated except
-- finance_access_grant.fag_admin_only (roles = PUBLIC, uses is_exec()), and anon has no table privilege on that table, so
-- the rule is never evaluated for anon. One of the nine, can_override_unavailability(), returns TRUE for a caller with no
-- login (its first line is "auth.uid() is null -- server-side / service context"), so today a visitor can ask it and get "yes".
--
-- WHAT CHANGES: PUBLIC and anon lose EXECUTE on the nine; authenticated and service_role keep it (granted explicitly, no
-- change for them); postgres (the owner) keeps it through its own entry. Nothing else changes: no function body, no policy,
-- no table, no other function's grants.
--
-- NOT TOUCHED (and why): the 11 ai_dev_session_* / ai_dev_worker_* functions. They check a secret token inside, but they
-- are called by design with the PUBLIC anon key plus that token (scripts/agent/lib/crmQueue.mjs, scripts/agent/ticket-session.mjs;
-- docs/agent/CRM_WORKER.md: "No service_role key exists in this design"). Revoking anon would stop the Claude Code worker and
-- session scripts. That is an owner decision, so they stay signed-out callable (11 left, all token-gated).
--
-- VERIFY AFTER MERGE (merging is not applying): signed-out-callable owner-rights functions in public: 20 -> 11 (the 11 above).
-- Proof: supabase/tests/definer_revoke_batch3/01_rollback_test.template.sql (built with build_proof_batch.sh).
--
-- ROLLBACK: supabase/rollbacks/20261128023000_rollback_definer_revoke_batch3_role_helpers.sql
--
-- INDEPENDENT REVIEWER REQUIRED before merge.

do $$
declare
  v_fns text[] := array[
    'public._has_functional_role(text[])',
    'public._is_accounting_exceptions_leadership()',
    'public.can_override_unavailability()',
    'public.can_run_payout()',
    'public.can_see_task(uuid,uuid,uuid,uuid,uuid)',
    'public.has_finance_access()',
    'public.is_exec()',
    'public.is_exec_or_home_director()',
    'public.kb_category_visible(uuid)'];
  s text;
  v_sig regprocedure;
begin
  foreach s in array v_fns loop
    v_sig := s::regprocedure;               -- raises if the function does not exist
    execute format('revoke all on function %s from public, anon', v_sig);
    execute format('grant execute on function %s to authenticated, service_role', v_sig);
  end loop;

  -- self-check
  if exists (
    select 1 from unnest(v_fns) u(sig)
    join pg_proc p on p.oid = u.sig::regprocedure
    where has_function_privilege('anon', p.oid, 'EXECUTE')
       or has_function_privilege('public', p.oid, 'EXECUTE')
       or not has_function_privilege('authenticated', p.oid, 'EXECUTE')
       or not has_function_privilege('service_role', p.oid, 'EXECUTE')
       or not has_function_privilege('postgres', p.oid, 'EXECUTE')
  ) then
    raise exception 'self-check failed: signed-out access remains, or authenticated/service_role/postgres lost access, on a batch 3 function';
  end if;
end $$;
