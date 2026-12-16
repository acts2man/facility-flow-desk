-- Live proof for migration 20261210234200_can_access_ssn_add_compliance_manager.sql
--
-- Runs the migration and then checks it, in ONE transaction that always ends in
-- RAISE EXCEPTION, so nothing is kept: _can_access_ssn() is restored to its
-- pre-migration definition the moment this finishes, whatever the result.
--
-- It impersonates each login by setting request.jwt.claims (the same claim
-- auth.uid() reads), so the gate is exercised exactly as a signed-in caller
-- would reach it, against the REAL normalize_role / user_profile /
-- functional_assignment rows.
--
--   the two Team Lead logins      -> true  (the point of the change)
--   both placement agents         -> false (owner asked this be confirmed)
--   overseer / home_admin /
--   home_director / caregiver     -> false
--   RSC / exec / app_manager      -> true  (unchanged)
--   signed out (no claim)         -> false
begin;

-- ── the migration, verbatim ────────────────────────────────────────────────────
create or replace function public._can_access_ssn()
 returns boolean
 language sql
as $function$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and (up.role = 'admin' or normalize_role(fa.assigned_role) in
        ('executive_director','office_manager','accounting_manager',
         'resident_services_coordinator','app_manager','it_department',
         'compliance_manager'))
  );
$function$;

-- ── the checks ────────────────────────────────────────────────────────────────
do $$
declare
  v_pass int := 0;
  v_fail int := 0;
  v_report text := '';
  r record;
  v_got boolean;
begin
  for r in
    select 'Team Lead (compliance_manager) ' || up.email as label, up.id as uid, true as expect
      from user_profile up
      join functional_assignment fa on fa.user_email = up.email
     where normalize_role(fa.assigned_role) = 'compliance_manager'
    union all
    select 'placement_agent ' || up.email, up.id, false
      from user_profile up
      join functional_assignment fa on fa.user_email = up.email
     where normalize_role(fa.assigned_role) = 'placement_agent'
    union all
    select normalize_role(fa.assigned_role) || ' ' || up.email, up.id, false
      from user_profile up
      join functional_assignment fa on fa.user_email = up.email
     where normalize_role(fa.assigned_role) in ('home_overseer','home_admin','home_director','caregiver')
       and up.role <> 'admin'
    union all
    select normalize_role(fa.assigned_role) || ' ' || up.email, up.id, true
      from user_profile up
      join functional_assignment fa on fa.user_email = up.email
     where normalize_role(fa.assigned_role) in
           ('resident_services_coordinator','executive_director','app_manager','office_manager','accounting_manager')
  loop
    perform set_config('request.jwt.claims',
                       json_build_object('sub', r.uid::text, 'role', 'authenticated')::text, true);
    v_got := public._can_access_ssn();
    if v_got is not distinct from r.expect then
      v_pass := v_pass + 1;
      v_report := v_report || format(E'PASS  %s -> %s\n', r.label, v_got);
    else
      v_fail := v_fail + 1;
      v_report := v_report || format(E'FAIL  %s -> %s (expected %s)\n', r.label, v_got, r.expect);
    end if;
  end loop;

  -- signed out: no claim at all
  perform set_config('request.jwt.claims', '', true);
  v_got := public._can_access_ssn();
  if v_got = false then
    v_pass := v_pass + 1; v_report := v_report || E'PASS  signed out -> false\n';
  else
    v_fail := v_fail + 1; v_report := v_report || format(E'FAIL  signed out -> %s (expected false)\n', v_got);
  end if;

  -- the function kept its shape: still SECURITY INVOKER, still no search_path
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = '_can_access_ssn'
                and p.prosecdef = false and p.proconfig is null) then
    v_pass := v_pass + 1; v_report := v_report || E'PASS  _can_access_ssn is SECURITY INVOKER with no search_path\n';
  else
    v_fail := v_fail + 1; v_report := v_report || E'FAIL  _can_access_ssn changed security/config attributes\n';
  end if;

  -- _can_access_sensitive_docs was NOT touched: it must still exclude compliance_manager
  if (select pg_get_functiondef(p.oid) not ilike '%compliance_manager%'
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = '_can_access_sensitive_docs') then
    v_pass := v_pass + 1; v_report := v_report || E'PASS  _can_access_sensitive_docs still excludes compliance_manager\n';
  else
    v_fail := v_fail + 1; v_report := v_report || E'FAIL  _can_access_sensitive_docs was changed\n';
  end if;

  -- Always raise: this rolls the migration back, and carries the report out with it.
  raise exception E'ROLLBACK BY DESIGN - nothing kept\n%\n--- % pass, % fail ---',
    v_report, v_pass, v_fail;
end $$;

rollback;
