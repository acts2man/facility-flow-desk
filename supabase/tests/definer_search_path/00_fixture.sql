-- Throwaway model for the temp-table shadowing proof. Loaded AFTER supabase/tests/facility_lease_payment_gate/00_fixture.sql (which carries the
-- real live bodies of can_run_payout(), _has_functional_role() and normalize_role(), the roles, the auth.uid() stub, user_profile,
-- functional_assignment, facility_lease(id) and facility_lease_payment with its BEFORE-state policy). The real migrations 20261212191500 (lease
-- gate, #1351) and 20261212191600 (lease payment gate, #1288) are applied by verify-definer-search-path-sql.sh right after this file.
-- REAL, copied from live (read-only pg_get_functiondef, 2026-12-13); md5(prosrc) is asserted equal to the live value in 01_proof.sql:
--   has_finance_access, can_use_billing_money_tables, can_use_bed_lease_payouts (SECURITY DEFINER, search_path = public as on live)
--   _can_access_ssn, _can_impersonate, _can_manage_external_link, _can_read_audit_log, _current_functional_role, _is_bank_statement_leadership
--   (SECURITY INVOKER, NO search_path, exactly as on live; used inside RLS policies there)
-- NOT real: the tables (only the columns these functions read), the probe tables below (stand-ins for "a table whose policy calls the gate"),
--   the zz_* functions (synthetic: one per path rule of the migration).
\set ON_ERROR_STOP 1
do $$ begin execute format('alter database %I set search_path = "$user", public, extensions', current_database()); end $$;
create schema if not exists extensions;
create schema if not exists zz_other;
create or replace function extensions.zz_ext_fn(p text) returns text language sql immutable as $$ select 'ext:' || p $$;

alter table public.user_profile add column department text, add column departments jsonb, add column tab_access jsonb;
create table public.finance_access_grant (user_id uuid, revoked_at timestamptz, starts_on date, expires_on date);

insert into public.user_profile(id, email, is_active, role, department) values
  ('00000000-0000-0000-0000-000000000012', 'homedir@x.test',  true, 'user', null),
  ('00000000-0000-0000-0000-000000000013', 'acctdept@x.test', true, 'user', 'accounting'),
  ('00000000-0000-0000-0000-000000000014', 'rsc@x.test',      true, 'user', null),
  ('00000000-0000-0000-0000-000000000015', 'it@x.test',       true, 'user', null);
insert into public.functional_assignment(user_email, assigned_role) values
  ('homedir@x.test', 'home_director'), ('acctdept@x.test', 'caregiver'), ('rsc@x.test', 'resident_services_coordinator'), ('it@x.test', 'it_department');

-- ---- SECURITY DEFINER gates, search_path = public (live) ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_finance_access()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from user_profile up
    where up.id = auth.uid() and up.is_active
      and (up.role = 'admin'
           or up.department = 'accounting'
           or up.departments ? 'accounting')
  )
  or exists (
    select 1 from finance_access_grant g
    join user_profile up on up.id = g.user_id and up.is_active
    where g.user_id = auth.uid() and g.revoked_at is null
      and (now() at time zone 'America/Los_Angeles')::date between g.starts_on and g.expires_on
  );
$function$;

CREATE OR REPLACE FUNCTION public.can_use_billing_money_tables()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.has_finance_access()
      or exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (
             -- the three full-access seats that run finance (primary role only). compliance_manager (Team Lead) removed:
             -- it keeps blanket ROUTE access in canAccess, but it has no payroll or bank-import access, so it gets no
             -- money-table access here either.
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager')
             -- owner decision 2026-11-24: accounting_manager and resident_services_coordinator keep read + write,
             -- as the primary OR an additional role
          or normalize_role(fa.assigned_role) in ('accounting_manager','resident_services_coordinator')
          or coalesce(fa.additional_roles, '[]'::jsonb) ?| array['accounting_manager','resident_services_coordinator']
             -- tab grants that open the finance and bank pages
          or exists (select 1
                       from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok
                      where tok = 'Finance' or tok like 'Bank Activity%')
             -- platform admin with no functional role (canAccess fallback)
          or (fa.assigned_role is null and up.role = 'admin')
       )
  );
$function$;

CREATE OR REPLACE FUNCTION public.can_use_bed_lease_payouts()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.can_use_billing_money_tables()
      or exists (
    select 1
      from user_profile up
     where up.id = auth.uid()
       and up.is_active
       and coalesce(up.tab_access, '[]'::jsonb) ?| array['Facilities','Facilities:bed-lease']
  );
$function$;

-- ---- SECURITY INVOKER role helpers, NO search_path (live) -----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._can_access_ssn()
 RETURNS boolean
 LANGUAGE sql
AS $function$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and (up.role = 'admin' or normalize_role(fa.assigned_role) in
        ('executive_director','office_manager','accounting_manager',
         'resident_services_coordinator','app_manager','it_department',
         'compliance_manager','home_director'))
  );
$function$;

-- _can_impersonate and _can_read_audit_log have CRLF line endings on live; reproduced so the md5 matches
do $$ begin
  execute 'create or replace function public._can_impersonate() returns boolean language sql as $function$'
    || replace(E'\n  select exists (\n    select 1 from user_profile up\n    left join functional_assignment fa on fa.user_email = up.email\n    where up.id = auth.uid()\n      and (up.role = ''admin'' or normalize_role(fa.assigned_role) in (''app_manager'',''executive_director''))\n  );\n', E'\n', E'\r\n')
    || '$function$';
  execute 'create or replace function public._can_read_audit_log() returns boolean language sql stable as $function$'
    || replace(E'\n  select exists (\n    select 1 from user_profile up\n    left join functional_assignment fa on fa.user_email = up.email\n    where up.id = auth.uid()\n      and (up.role = ''admin''\n           or normalize_role(fa.assigned_role) in\n              (''executive_director'',''app_manager'',''it_department'',''compliance_manager''))\n  );\n', E'\n', E'\r\n')
    || '$function$';
end $$;

CREATE OR REPLACE FUNCTION public._can_manage_external_link()
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and normalize_role(fa.assigned_role) in ('executive_director','app_manager')
  );
$function$;

CREATE OR REPLACE FUNCTION public._current_functional_role()
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  select normalize_role(fa.assigned_role)
    from user_profile up
    join functional_assignment fa on fa.user_email = up.email
   where up.id = auth.uid()
   limit 1;
$function$;

CREATE OR REPLACE FUNCTION public._is_bank_statement_leadership()
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and normalize_role(fa.assigned_role) in ('app_manager', 'executive_director', 'office_manager')
  );
$function$;
grant execute on function public.has_finance_access(), public.can_use_billing_money_tables(), public.can_use_bed_lease_payouts(),
  public._can_access_ssn(), public._can_impersonate(), public._can_manage_external_link(), public._can_read_audit_log(),
  public._current_functional_role(), public._is_bank_statement_leadership() to authenticated, service_role;

-- ---- stand-ins for "a table whose policy calls the gate" (the same shape as live: select to authenticated using (select gate())) ----
create table public.money_probe (id int primary key);
create table public.ssn_probe   (id int primary key);
create table public.link_probe  (id int primary key);
insert into public.money_probe values (1), (2);
insert into public.ssn_probe   values (1), (2), (3);
insert into public.link_probe  values (1);
alter table public.money_probe enable row level security;
alter table public.ssn_probe   enable row level security;
alter table public.link_probe  enable row level security;
create policy money_probe_sel on public.money_probe for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy ssn_probe_sel   on public.ssn_probe   for select to authenticated using ((select public._can_access_ssn()));
create policy link_probe_sel  on public.link_probe  for select to authenticated using ((select public._can_manage_external_link()));
grant select on public.money_probe, public.ssn_probe, public.link_probe to authenticated;

-- ---- synthetic functions, one per rule of the migration --------------------------------------------------------------------
create function public.zz_sp_none()          returns bigint language sql stable security definer as $$ select count(*) from user_profile $$;
create function public.zz_sp_none_ext()      returns text   language plpgsql security definer as $$ begin return zz_ext_fn('x'); end $$;   -- needs `extensions`, unqualified
create function public.zz_sp_public()        returns bigint language sql stable security definer set search_path = public as $$ select count(*) from user_profile $$;
create function public.zz_sp_public_ext()    returns text   language plpgsql security definer set search_path = public, extensions as $$ begin return zz_ext_fn('y'); end $$;
create function public.zz_sp_pgcat()         returns bigint language sql stable security definer set search_path = pg_catalog, public as $$ select count(*) from user_profile $$;
create function public.zz_sp_empty()         returns bigint language sql stable security definer set search_path = '' as $$ select count(*) from public.user_profile $$;
create function public.zz_sp_temp_first()    returns bigint language sql stable security definer set search_path = pg_temp, public as $$ select count(*) from user_profile $$;
create function public.zz_sp_ok()            returns bigint language sql stable security definer set search_path = public, pg_temp as $$ select count(*) from user_profile $$;
create function public.zz_sp_invoker_free()  returns bigint language sql stable as $$ select count(*) from user_profile $$;           -- INVOKER, not named: must stay as is
create function zz_other.zz_sp_other()       returns bigint language sql stable security definer as $$ select count(*) from public.user_profile $$; -- other schema: must stay as is
grant execute on all functions in schema public to authenticated, service_role;
grant usage on schema zz_other, extensions to authenticated, service_role;
grant execute on function zz_other.zz_sp_other() to authenticated;
create table public.proof_log (phase text, login int, gate text, val text);

-- Stand-ins that carry REAL live names (so the rollback, which is generated from the live inventory, has something to restore for the two
-- rarer path shapes). Bodies are NOT live's: just enough to run.
create function public.support_can_access_internal_notes() returns boolean language sql stable security definer set search_path = '' as $$ select false $$;
create function public.task_close_pcp_chase_siblings() returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$ begin return new; end $$;
grant execute on function public.support_can_access_internal_notes() to authenticated, service_role;
