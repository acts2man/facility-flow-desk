-- Rollback for 20261128023000_definer_revoke_batch3_role_helpers.sql.
-- Not in supabase/migrations on purpose. Puts the nine role-helper functions back to the grant list they had before:
-- PUBLIC, anon, authenticated and service_role (postgres, the owner, never lost its own entry).
-- This REOPENS owner-rights functions to signed-out callers; use only to undo a confirmed breakage.
do $$
declare
  v_all text[] := array[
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
begin
  foreach s in array v_all loop
    execute format('grant execute on function %s to public, anon, authenticated, service_role', s::regprocedure);
  end loop;
end $$;
