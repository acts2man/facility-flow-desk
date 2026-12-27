-- Overseer narrow save path (PCP / dentist / language) on local PG16. Real: 20261227063000 policies + the new function. Stubs: overseer_lock_applies, overseer_can_access_resident (one home), audit trigger (writes actor + field changes like trg_audit_resident).
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims',true)::json->>'sub','')::uuid $$;
do $$ begin
 if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
 if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
 if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if; end $$;
grant usage on schema auth to authenticated, anon;
create table public.user_profile(id uuid primary key, email text, is_active boolean);
create table public.functional_assignment(user_email text, assigned_role text, additional_roles jsonb);
create function public.normalize_role(r text) returns text language sql immutable as $$ select lower(btrim(r)) $$;
create function public.can_file_incident_report() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where up.id=auth.uid() and up.is_active and fa.assigned_role is not null) $$;
grant select on public.user_profile, public.functional_assignment to authenticated;
create table public.resident(id uuid primary key default gen_random_uuid(), note text);
alter table public.resident enable row level security;
grant all on public.resident to authenticated;
create policy authenticated_all on public.resident for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.resident(note) select 'seed'||g from generate_series(1,12) g;
create table public.resident_alert(id uuid primary key default gen_random_uuid(), note text);
alter table public.resident_alert enable row level security;
grant all on public.resident_alert to authenticated;
create policy authenticated_all on public.resident_alert for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.resident_alert(note) select 'seed'||g from generate_series(1,12) g;
create table public.bed_lease_facility(id uuid primary key default gen_random_uuid(), note text);
alter table public.bed_lease_facility enable row level security;
grant all on public.bed_lease_facility to authenticated;
create policy authenticated_all on public.bed_lease_facility for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.bed_lease_facility(note) select 'seed'||g from generate_series(1,12) g;
create table public.resident_billing_flag(id uuid primary key default gen_random_uuid(), note text);
alter table public.resident_billing_flag enable row level security;
grant all on public.resident_billing_flag to authenticated;
create policy authenticated_all on public.resident_billing_flag for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.resident_billing_flag(note) select 'seed'||g from generate_series(1,12) g;
create table public.insurance_policy(id uuid primary key default gen_random_uuid(), note text);
alter table public.insurance_policy enable row level security;
grant all on public.insurance_policy to authenticated;
create policy insurance_policy_authenticated_all on public.insurance_policy for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.insurance_policy(note) select 'seed'||g from generate_series(1,12) g;
create table public.resident_hold_event(id uuid primary key default gen_random_uuid(), note text);
alter table public.resident_hold_event enable row level security;
grant all on public.resident_hold_event to authenticated;
create policy authenticated_all on public.resident_hold_event for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.resident_hold_event(note) select 'seed'||g from generate_series(1,12) g;
create table public.assignment(id uuid primary key default gen_random_uuid(), note text);
alter table public.assignment enable row level security;
grant all on public.assignment to authenticated;
create policy authenticated_all on public.assignment for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.assignment(note) select 'seed'||g from generate_series(1,12) g;
create table public.bed(id uuid primary key default gen_random_uuid(), note text);
alter table public.bed enable row level security;
grant all on public.bed to authenticated;
create policy authenticated_all on public.bed for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.bed(note) select 'seed'||g from generate_series(1,12) g;
create table public.room(id uuid primary key default gen_random_uuid(), note text);
alter table public.room enable row level security;
grant all on public.room to authenticated;
create policy authenticated_all on public.room for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.room(note) select 'seed'||g from generate_series(1,12) g;
create table public.facility(id uuid primary key default gen_random_uuid(), note text);
alter table public.facility enable row level security;
grant all on public.facility to authenticated;
create policy authenticated_all on public.facility for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.facility(note) select 'seed'||g from generate_series(1,12) g;
create table public.care_home(id uuid primary key default gen_random_uuid(), note text);
alter table public.care_home enable row level security;
grant all on public.care_home to authenticated;
create policy authenticated_all on public.care_home for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.care_home(note) select 'seed'||g from generate_series(1,12) g;
create table public.facility_document(id uuid primary key default gen_random_uuid(), note text);
alter table public.facility_document enable row level security;
grant all on public.facility_document to authenticated;
create policy facility_document_authenticated_all on public.facility_document for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.facility_document(note) select 'seed'||g from generate_series(1,12) g;
create table public.resident_document(id uuid primary key default gen_random_uuid(), note text);
alter table public.resident_document enable row level security;
grant all on public.resident_document to authenticated;
create policy authenticated_all on public.resident_document for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
insert into public.resident_document(note) select 'seed'||g from generate_series(1,12) g;
insert into public.user_profile values ('00000000-0000-0000-0000-000000000001','exec@x.test',true);
insert into public.functional_assignment values ('exec@x.test','executive_director','[]'::jsonb);
insert into public.user_profile values ('00000000-0000-0000-0000-000000000002','appmgr@x.test',true);
insert into public.functional_assignment values ('appmgr@x.test','app_manager','[]'::jsonb);
insert into public.user_profile values ('00000000-0000-0000-0000-000000000003','office@x.test',true);
insert into public.functional_assignment values ('office@x.test','office_manager','[]'::jsonb);
insert into public.user_profile values ('00000000-0000-0000-0000-000000000004','accounting@x.test',true);
insert into public.functional_assignment values ('accounting@x.test','accounting_manager','[]'::jsonb);
insert into public.user_profile values ('00000000-0000-0000-0000-000000000005','rsc@x.test',true);
insert into public.functional_assignment values ('rsc@x.test','resident_services_coordinator','[]'::jsonb);
insert into public.user_profile values ('00000000-0000-0000-0000-000000000006','placement@x.test',true);
insert into public.functional_assignment values ('placement@x.test','placement_agent','[]'::jsonb);
insert into public.user_profile values ('00000000-0000-0000-0000-000000000007','homedir@x.test',true);
insert into public.functional_assignment values ('homedir@x.test','home_director','[]'::jsonb);
insert into public.user_profile values ('00000000-0000-0000-0000-000000000008','teamlead@x.test',true);
insert into public.functional_assignment values ('teamlead@x.test','compliance_manager','[]'::jsonb);
insert into public.user_profile values ('00000000-0000-0000-0000-000000000009','caregiver@x.test',true);
insert into public.functional_assignment values ('caregiver@x.test','caregiver','[]'::jsonb);
insert into public.user_profile values ('00000000-0000-0000-0000-000000000010','overseer@x.test',true);
insert into public.functional_assignment values ('overseer@x.test','home_overseer','[]'::jsonb);
insert into public.user_profile values ('00000000-0000-0000-0000-000000000011','homeadmin@x.test',true);
insert into public.functional_assignment values ('homeadmin@x.test','home_admin','[]'::jsonb);
insert into public.user_profile values ('00000000-0000-0000-0000-000000000012','backup_rsc_caregiver@x.test',true);
insert into public.functional_assignment values ('backup_rsc_caregiver@x.test','caregiver','["resident_services_coordinator"]'::jsonb);
insert into public.user_profile values ('00000000-0000-0000-0000-000000000013','inactive@x.test',false);
insert into public.functional_assignment values ('inactive@x.test','executive_director','[]'::jsonb);
\i supabase/migrations/20261227063000_resident_records_change_roles.sql
alter table public.resident add column pcp_status text, add column cheema_pcp boolean, add column cheema_appt_date date, add column cheema_appt_time text, add column pcp_address text,
  add column current_pcp_name text, add column current_pcp_phone text, add column pcp_appointment_date date, add column pcp_appointment_time text, add column pcp_override_reason text,
  add column pcp_override_reason_category text, add column pcp_override_expires_at date, add column pcp_notes text, add column pcp_override_by text, add column pcp_override_date timestamptz,
  add column pcp_override_resolved_at timestamptz, add column dentist_name text, add column dentist_address text, add column dentist_phone text, add column dentist_notes text,
  add column language_read text, add column ambulatory_status text, add column ssn_last4 text;
insert into public.resident(id, note, ssn_last4) values ('00000000-0000-0000-0000-00000000aaaa','mine','1111'), ('00000000-0000-0000-0000-00000000bbbb','other home','2222');
create function public.overseer_lock_applies() returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on fa.user_email=up.email where up.id=auth.uid() and fa.assigned_role='home_overseer') $$;
create function public.overseer_can_access_resident(r text) returns boolean language sql stable as $$ select r = '00000000-0000-0000-0000-00000000aaaa' $$;
create table public.audit_log(id serial primary key, actor_id uuid, entity_type text, entity_id text, field_changes jsonb);
create function public.stub_audit() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin insert into public.audit_log(actor_id, entity_type, entity_id, field_changes) values (auth.uid(),'resident',new.id::text, to_jsonb(new)-'id'); return new; end $$;
create trigger trg_audit_resident after update on public.resident for each row execute function public.stub_audit();
create policy resident_overseer_home_lock on public.resident as restrictive for all to authenticated using (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(id::text)) with check (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(id::text));
\i supabase/migrations/20261227100000_overseer_resident_fields_save.sql
create temp table res(who text, what text, ok boolean, detail text); grant all on res to authenticated, anon;
create function try_save(p_uid text, p_res text, p_group text, p_fields jsonb) returns text language plpgsql as $$ begin
  perform set_config('request.jwt.claims', json_build_object('sub',p_uid)::text, false); set local role authenticated;
  begin perform public.overseer_resident_fields_save(p_res::uuid, p_group, p_fields); reset role; return 'ok'; exception when others then reset role; return sqlstate; end; end $$;
grant execute on function try_save(text,text,text,jsonb) to authenticated;
do $$ declare n int; r record; mine text := '00000000-0000-0000-0000-00000000aaaa'; oth text := '00000000-0000-0000-0000-00000000bbbb'; ov text := '00000000-0000-0000-0000-000000000010'; x text; begin
  -- direct write stays closed to her
  perform set_config('request.jwt.claims', json_build_object('sub',ov)::text, false); set local role authenticated;
  update public.resident set pcp_status='existing' where id=mine::uuid; get diagnostics n=row_count; reset role;
  insert into res values ('overseer','direct UPDATE of resident row refused (0 rows)', n=0, 'rows='||n);
  -- PCP save, own home
  x := try_save(ov, mine, 'pcp', '{"pcp_status":"existing","cheema_pcp":false,"current_pcp_name":"Dr Test","current_pcp_phone":"555","pcp_address":"1 Main","pcp_appointment_date":"2027-01-05","pcp_appointment_time":"10:00"}'::jsonb);
  select * into r from public.resident where id=mine::uuid;
  insert into res values ('overseer','PCP save on own home', x='ok' and r.pcp_status='existing' and r.current_pcp_name='Dr Test' and r.pcp_appointment_date='2027-01-05', x);
  insert into res values ('overseer','audit row written with her id', exists(select 1 from public.audit_log where entity_id=mine and actor_id=ov::uuid), 'trigger stub');
  insert into res values ('overseer','untouched columns unchanged', r.note='mine' and r.ssn_last4='1111', 'note/ssn');
  x := try_save(ov, mine, 'pcp', '{"pcp_status":"override","cheema_pcp":false,"pcp_override_reason":"family","pcp_override_reason_category":"x"}'::jsonb);
  select * into r from public.resident where id=mine::uuid;
  insert into res values ('overseer','bypass stamped by database', x='ok' and r.pcp_override_by='overseer@x.test' and r.pcp_override_date is not null, coalesce(r.pcp_override_by,'null'));
  x := try_save(ov, mine, 'dentist', '{"dentist_name":"D","dentist_phone":"1"}'::jsonb); insert into res values ('overseer','dentist save', x='ok', x);
  x := try_save(ov, mine, 'language', '{"language_read":"English","ambulatory_status":"walker"}'::jsonb); insert into res values ('overseer','language save', x='ok', x);
  -- refusals
  x := try_save(ov, mine, 'pcp', '{"note":"hacked"}'::jsonb); insert into res values ('overseer','other column refused', x='42501', x);
  x := try_save(ov, mine, 'pcp', '{"pcp_status":"existing","ssn_last4":"9999"}'::jsonb); insert into res values ('overseer','mixed good+bad column refused whole', x='42501', x);
  x := try_save(ov, mine, 'dentist', '{"pcp_status":"existing"}'::jsonb); insert into res values ('overseer','pcp key in dentist group refused', x='42501', x);
  x := try_save(ov, mine, 'pcp', '{"pcp_override_by":"someone"}'::jsonb); insert into res values ('overseer','stamp column not settable', x='42501', x);
  x := try_save(ov, oth, 'pcp', '{"pcp_status":"existing"}'::jsonb); insert into res values ('overseer','other home refused', x='42501', x);
  select * into r from public.resident where id=oth::uuid; insert into res values ('overseer','other home row untouched', r.pcp_status is null, 'ok');
  select * into r from public.resident where id=mine::uuid; insert into res values ('overseer','note/ssn still unchanged after refusals', r.note='mine' and r.ssn_last4='1111','ok');
  x := try_save(ov, mine, 'billing', '{"a":1}'::jsonb); insert into res values ('overseer','unknown group refused', x='22023', x);
  x := try_save(ov, mine, 'pcp', '{}'::jsonb); insert into res values ('overseer','empty refused', x='22023', x);
  -- everyone else: not this path
  x := try_save('00000000-0000-0000-0000-000000000009', mine, 'pcp', '{"pcp_status":"existing"}'::jsonb); insert into res values ('caregiver','refused', x='42501', x);
  x := try_save('00000000-0000-0000-0000-000000000001', mine, 'pcp', '{"pcp_status":"existing"}'::jsonb); insert into res values ('exec','not this path (uses direct update)', x='42501', x);
  x := try_save('00000000-0000-0000-0000-000000000011', mine, 'pcp', '{"pcp_status":"existing"}'::jsonb); insert into res values ('homeadmin','refused', x='42501', x);
  update public.user_profile set is_active=false where email='overseer@x.test';
  x := try_save(ov, mine, 'pcp', '{"pcp_status":"existing"}'::jsonb); insert into res values ('overseer(inactive)','refused', x='42501', x);
  update public.user_profile set is_active=true where email='overseer@x.test';
  begin set local role anon; perform public.overseer_resident_fields_save(mine::uuid,'pcp','{"pcp_status":"x"}'::jsonb); reset role; insert into res values ('anon','no execute', false,'allowed'); exception when others then reset role; insert into res values ('anon','no execute', sqlstate='42501', sqlstate); end;
end $$;
select case when bool_and(ok) then 'ALL PASS' else 'FAIL' end verdict, count(*) filter (where ok) pass, count(*) filter (where not ok) fail from res;
select who, what, detail from res where not ok;
