-- Authorization-renewal tasks go to the Accountant seat (owner decision 2026-12-31).
--
-- sync_payer_auth_tasks() (nightly) raises 'auth_renewal' tasks for ILS / ASC / CalAIM / ALTA
-- billing profiles whose authorization is missing or running out. It assigned them to the
-- active RSC (weekly_insurance_rsc_assignee()). They now go to the Accountant seat:
-- coverage_lapse_accounting_assignee() = oldest active login whose PRIMARY role is
-- accounting_manager (not excluded from task assignment); platform owner only if none.
-- By role, never by name, so it follows the seat. Backup holders are not copied.
--
-- 1. Patch the live function body in place (only the assignee lookup changes), refusing if the
--    lookup line is not found exactly once.
-- 2. Move every OPEN auth_renewal task that is not already the accountant's to the accountant.
--    Closed tasks, billing profiles, authorizations and invoices are not touched.

set local lock_timeout = '3s';

do $$
declare
  v_def text := pg_get_functiondef('public.sync_payer_auth_tasks()'::regprocedure);
  v_old text := 'SELECT user_id INTO v_rsc FROM public.weekly_insurance_rsc_assignee() LIMIT 1;';
  v_new text := 'SELECT user_id INTO v_rsc FROM public.coverage_lapse_accounting_assignee() LIMIT 1;';
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) then
    raise exception 'sync_payer_auth_tasks: assignee lookup not found exactly once; refusing to patch';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$$;

do $$
declare
  v_acct uuid;
begin
  select user_id into v_acct from public.coverage_lapse_accounting_assignee() limit 1;
  if v_acct is null then
    raise exception 'no accountant assignee found';
  end if;
  update public.task
     set assigned_to = v_acct,
         last_activity_at = now(),
         updated_at = now()
   where task_type = 'auth_renewal'
     and status not in ('approved', 'cancelled')
     and assigned_to is distinct from v_acct;
end;
$$;
