-- LOCAL REHEARSAL ONLY (throwaway cluster, never on live). Loaded after ../00_fixture.sql. Shapes the stand-in like production as READ on 2026-12-02:
-- 19 active logins (Q1/Q5): 4 platform admins (owner/app_manager + 3 executive directors), 8 borrowable non-admin logins that hold a functional role,
-- 7 staff logins with NO functional role; 5 numbered homes with an active resident each; one discharged resident with no assignment;
-- medication empty; medication_log holding ONE orphan row; a migration ledger whose max is earlier than the stamp.
alter table public.user_profile add column created_at timestamptz default now();
create schema supabase_migrations;
create table supabase_migrations.schema_migrations (version text primary key, name text, created_by text);
insert into supabase_migrations.schema_migrations values ('20261202090000', 'rehearsal_max', null);

do $f$
declare i int; e text; role_list text[] := array['compliance_manager', 'compliance_manager', 'placement_agent', 'placement_agent', 'accounting_manager', 'home_admin', 'home_director', 'office_manager'];
        h int; fid uuid; rid uuid; rm uuid; bd uuid; uid uuid;
begin
  -- the owner (app_manager) and 3 executive directors: platform role admin
  insert into public.user_profile (id, email, role, is_active, created_at) values ('41e48971-5109-4b7f-b81c-02177f6cf06a', 'owner@rehearsal.test', 'admin', true, now() - interval '100 days');
  insert into public.functional_assignment (user_email, assigned_role) values ('owner@rehearsal.test', 'app_manager');
  for i in 1..3 loop
    insert into public.user_profile (id, email, role, is_active, created_at) values (gen_random_uuid(), 'execdir' || i || '@rehearsal.test', 'admin', true, now() - interval '90 days' + i * interval '1 day');
    insert into public.functional_assignment (user_email, assigned_role) values ('execdir' || i || '@rehearsal.test', 'executive_director');
  end loop;
  -- the 8 borrowable logins
  for i in 1..8 loop
    e := 'pool' || i || '@rehearsal.test';
    insert into public.user_profile (id, email, role, is_active, created_at) values (gen_random_uuid(), e, case when i % 2 = 0 then 'user' else 'staff' end, true, now() - interval '50 days' + i * interval '1 day');
    insert into public.functional_assignment (user_email, assigned_role, additional_roles) values (e, role_list[i],
      case when i = 5 then '["placement_agent","resident_services_coordinator"]'::jsonb else null end);
  end loop;
  -- the 7 staff logins with no functional role (must NEVER be borrowed)
  for i in 1..7 loop
    insert into public.user_profile (id, email, role, is_active, created_at) values (gen_random_uuid(), 'staff' || i || '@rehearsal.test', 'staff', true, now() - interval '200 days' + i * interval '1 day');
  end loop;
  -- real-style homes: numbers 1, 2, 3, 10, 11 (numeric order matters: 2 sorts before 10)
  foreach h in array array[1, 2, 3, 10, 11] loop
    fid := gen_random_uuid(); rm := gen_random_uuid(); bd := gen_random_uuid(); rid := gen_random_uuid();
    insert into public.facility values (fid, 'main', 'active', h::text);
    insert into public.room values (rm, fid); insert into public.bed values (bd, rm);
    insert into public.resident values (rid, 'active', false);
    insert into public.assignment (resident_id, bed_id, status) values (rid, bd, 'active');
    -- some borrowed logins carry REAL home access that must not leak into an overseer seat
    if h = 1 then insert into public.user_facility_access (user_id, user_email, facility_id) select id, email, fid from public.user_profile where email = 'pool3@rehearsal.test'; end if;
  end loop;
  insert into public.resident values (gen_random_uuid(), 'discharged', false);            -- r3: a real resident with no active assignment
  insert into public.medication_log (medication_id, resident_id, status) values (gen_random_uuid(), (select id from public.resident limit 1), 'given');  -- the one real orphan
end $f$;
