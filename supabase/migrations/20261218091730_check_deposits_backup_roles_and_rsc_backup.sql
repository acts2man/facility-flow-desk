-- Check Deposits honors a BACKUP role (additional_roles), and the Resident Services Coordinator seat gets backup
-- accounting_manager + placement_agent.
--
-- Owner rule (2026-12-17): a backup role gives the same access and the same tasks as the primary holder, and access is
-- always role-based. can_use_check_deposits() previously read functional_assignment.assigned_role only, so a backup
-- accountant was refused by every Check Deposits RPC and by the private receipt bucket policies (they all call this
-- function). It now accepts the same four roles held as the primary role OR in additional_roles. Everything else in
-- 20261215163300_check_deposit_queue.sql is unchanged (the depositor still cannot audit her own deposit).
-- Client twin: CHECK_DEPOSIT_ROLES / canUseCheckDeposits(functionalRole, additionalRoles) in src/lib/permissions.js.

create or replace function public.can_use_check_deposits()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and coalesce(up.is_active, false)
      and (
        public.normalize_role(fa.assigned_role) = any (array[
          'accounting_manager', 'office_manager', 'executive_director', 'app_manager'
        ])
        or exists (
          select 1
          from jsonb_array_elements_text(
            case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end
          ) ar(role)
          where public.normalize_role(ar.role) = any (array[
            'accounting_manager', 'office_manager', 'executive_director', 'app_manager'
          ])
        )
      )
  );
$$;

revoke all on function public.can_use_check_deposits() from public, anon;
grant execute on function public.can_use_check_deposits() to authenticated, service_role;

-- Backup roles for the RSC seat (the active login whose primary role is resident_services_coordinator and whose
-- department list already holds resident_services, placement and accounting). Adds only the roles not already there;
-- a no-op when the row is absent or already carries them.
update public.functional_assignment fa
set additional_roles = coalesce(fa.additional_roles, '[]'::jsonb)
      || (select coalesce(jsonb_agg(r), '[]'::jsonb)
          from unnest(array['accounting_manager', 'placement_agent']) r
          where not (coalesce(fa.additional_roles, '[]'::jsonb) ? r))
where lower(fa.user_email) = 'sophi.3c09@gmail.com'
  and public.normalize_role(fa.assigned_role) = 'resident_services_coordinator';
