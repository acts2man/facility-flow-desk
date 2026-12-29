-- Local PG16 proof (throwaway cluster). Run: runuser -u postgres -- bash scripts/verify-insurance-address-gate-sql.sh
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
create table user_profile(id uuid, email text, is_active bool, role text, display_name text, first_name text, last_name text);
create table functional_assignment(user_email text, assigned_role text, additional_roles jsonb);
create table insurance_policy(id uuid primary key, resident_id uuid, mailing_address text, mailing_address_source text, address_verified_at timestamptz, address_verified_by text, updated_at timestamptz);
create table system_alert(context_key text, alert_type text, alert_domain text, resolved_at timestamptz, resolved_by text, resolved_notes text, updated_at timestamptz);
create function normalize_role(r text) returns text language sql immutable as $$ select r $$;
create function overseer_lock_applies() returns bool language sql as $$ select false $$;
create function overseer_can_access_resident(t text) returns bool language sql as $$ select false $$;
create function _has_functional_role(p_roles text[]) returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $$
  select exists (select 1 from user_profile up join functional_assignment fa on fa.user_email = up.email
     where up.id = auth.uid() and (normalize_role(fa.assigned_role) = any(p_roles)
       or exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar where normalize_role(ar) = any(p_roles)))); $$;
create function is_exec() returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $$
  select exists (select 1 from user_profile up where up.id = auth.uid() and up.is_active and up.role = 'admin'); $$;
\i supabase/migrations/20261225140000_insurance_mailing_address_gate.sql
\i supabase/migrations/20261225140000_insurance_mailing_address_gate.sql
insert into user_profile values
 ('00000000-0000-0000-0000-000000000001','julie@x','t','user','Julie V',null,null),
 ('00000000-0000-0000-0000-000000000002','cg@x','t','user','Care Giver',null,null),
 ('00000000-0000-0000-0000-000000000003','ed@x','t','admin','Exec Name',null,null),
 ('00000000-0000-0000-0000-000000000004','off@x','t','user','Overseer',null,null),
 ('00000000-0000-0000-0000-000000000005','gone@x','f','user','Gone',null,null),
 ('00000000-0000-0000-0000-000000000006','am@x','t','user','App Mgr',null,null);
insert into functional_assignment values
 ('julie@x','compliance_manager','["resident_services_coordinator","placement_agent"]'),
 ('cg@x','caregiver','[]'),('ed@x','executive_director','[]'),('off@x','home_overseer','[]'),
 ('gone@x','resident_services_coordinator','[]'),('am@x','app_manager','[]');
insert into insurance_policy(id,resident_id) values ('aaaaaaaa-0000-0000-0000-000000000001', gen_random_uuid());
insert into system_alert values ('medi_cal_addr_aaaaaaaa-0000-0000-0000-000000000001','medi_cal_address_verify','insurance',null,null,null,null);
grant usage on schema public, auth to authenticated, anon;
grant select, update on all tables in schema public to authenticated;
do $$
declare r jsonb; ok bool; pid uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  procedure_dummy int;
begin
  -- anon: no EXECUTE
  assert not has_function_privilege('anon','public.save_insurance_mailing_address(uuid,text,text,text)','execute'), 'FAIL anon can execute';
  raise notice 'PASS anon has no execute';
  -- refused seats
  foreach ok in array array[true] loop null; end loop;
end $$;
set role authenticated;
do $$
declare pid uuid := 'aaaaaaaa-0000-0000-0000-000000000001'; u text; r jsonb; refused bool;
begin
  foreach u in array array['00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000005'] loop
    perform set_config('t.uid', u, true); refused := false;
    begin perform public.save_insurance_mailing_address(pid,'1 Evil St','other','Anyone'); exception when insufficient_privilege then refused := true; end;
    assert refused, 'FAIL not refused: '||u;
    raise notice 'PASS refused %', u;
  end loop;
  assert (select mailing_address is null from public.insurance_policy where id=pid), 'FAIL row changed by refused call';
  raise notice 'PASS refused calls changed nothing';
  -- Julie (primary Team Lead, additional RSC): allowed, name from server not from p_saved_by
  perform set_config('t.uid','00000000-0000-0000-0000-000000000001', true);
  r := public.save_insurance_mailing_address(pid,'1 Home St','home','Spoofed Name');
  assert (r->>'ok')::bool and r->>'address_verified_by' = 'Julie V', 'FAIL julie: '||r::text;
  assert (r->>'alerts_resolved')::int = 1, 'FAIL alert not resolved';
  raise notice 'PASS Julie allowed via additional role, by = Julie V (spoof ignored)';
  -- Executive director and app manager: Leadership
  perform set_config('t.uid','00000000-0000-0000-0000-000000000003', true);
  r := public.save_insurance_mailing_address(pid,'2 Exec St','other','Troy');
  assert r->>'address_verified_by' = 'Leadership', 'FAIL exec: '||r::text;
  perform set_config('t.uid','00000000-0000-0000-0000-000000000006', true);
  r := public.save_insurance_mailing_address(pid,'3 AM St','home','Troy');
  assert r->>'address_verified_by' = 'Leadership', 'FAIL app mgr: '||r::text;
  raise notice 'PASS executive_director / app_manager recorded as Leadership';
  r := public.save_insurance_mailing_address(pid,'  ','home','x');
  assert not (r->>'ok')::bool, 'FAIL blank accepted';
  raise notice 'PASS blank address still refused (ok=false)';
end $$;
