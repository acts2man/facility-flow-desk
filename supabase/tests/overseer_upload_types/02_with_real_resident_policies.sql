-- 03: overseer Compliance/Documents upload against the REAL 20261227063000 policies plus the live restrictive overseer policies (stubs for lock / home / visible types). Local PG16.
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
alter table public.resident_document add column document_type text, add column resident_id uuid;
create function public.overseer_lock_applies() returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on fa.user_email=up.email where up.id=auth.uid() and fa.assigned_role='home_overseer') $$;
create function public.overseer_can_access_resident(r uuid) returns boolean language sql stable as $$ select r = '00000000-0000-0000-0000-00000000aaaa'::uuid $$;
create function public.overseer_visible_doc_types() returns text[] language sql immutable as $$ select array['lic_602','lic_603','lic_625','pcs_form','insurance_card','face_sheet'] $$;
create policy resident_document_overseer_home_lock on public.resident_document as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(resident_id)) with check (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(resident_id));
create policy resident_document_overseer_visible_types on public.resident_document as restrictive for select to authenticated
  using (not (select public.overseer_lock_applies()) or document_type = any (public.overseer_visible_doc_types()));
create policy resident_document_overseer_no_update on public.resident_document as restrictive for update to authenticated using (not (select public.overseer_lock_applies()));
create policy resident_document_overseer_no_delete on public.resident_document as restrictive for delete to authenticated using (not (select public.overseer_lock_applies()));
create policy resident_document_overseer_insert_pcs_only on public.resident_document as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()) or document_type = 'pcs_form');
create temp table res(who text, what text, ok boolean, detail text); grant all on res to authenticated;
create function try_doc(p_uid text, p_res uuid, p_type text) returns text language plpgsql as $$ declare i uuid; seen int; begin
  perform set_config('request.jwt.claims', json_build_object('sub',p_uid)::text, false); set local role authenticated;
  begin insert into public.resident_document(resident_id, document_type, note) values (p_res, p_type, 'proof') returning id into i;
    select count(*) into seen from public.resident_document where id=i; reset role; return case when seen=1 then 'ok' else 'inserted-but-unreadable' end;
  exception when others then reset role; return sqlstate; end; end $$;
create function ov(p_res uuid, p_type text) returns text language sql as $$ select try_doc('00000000-0000-0000-0000-000000000010', p_res, p_type) $$;
insert into res select 'overseer(before)', 'lic_602 on her home refused today', ov('00000000-0000-0000-0000-00000000aaaa','lic_602')='42501', 'baseline';
\i supabase/migrations/20261227090000_overseer_document_upload_types.sql
do $$ declare t text; begin
 foreach t in array array['lic_602','lic_603','lic_625','pcs_form','insurance_card','face_sheet'] loop
   insert into res values ('overseer','upload '||t||' to her home + read back', ov('00000000-0000-0000-0000-00000000aaaa',t)='ok', ov('00000000-0000-0000-0000-00000000aaaa',t));
 end loop;
 foreach t in array array['social_security_card','ach_cc_form','payee_letter'] loop
   insert into res values ('overseer','upload '||t||' refused', ov('00000000-0000-0000-0000-00000000aaaa',t)='42501', 'hidden type');
 end loop;
 insert into res values ('overseer','upload to another home refused', ov('00000000-0000-0000-0000-00000000bbbb','lic_602')='42501','home lock');
 insert into res values ('exec','any type, any resident', try_doc('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000bbbb','social_security_card')='ok','ok');
 insert into res values ('teamlead','any type', try_doc('00000000-0000-0000-0000-000000000008','00000000-0000-0000-0000-00000000bbbb','lic_602')='ok','ok');
 insert into res values ('caregiver','insert refused', try_doc('00000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-00000000bbbb','lic_602')='42501','refused');
 insert into res values ('homeadmin','insert refused', try_doc('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-00000000bbbb','lic_602')='42501','refused');
end $$;
do $$ declare n int; begin
 perform set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000010"}',false); set local role authenticated;
 update public.resident_document set note='u' where resident_id='00000000-0000-0000-0000-00000000aaaa'; get diagnostics n=row_count; insert into res values ('overseer','update refused', n=0,'rows='||n);
 delete from public.resident_document where resident_id='00000000-0000-0000-0000-00000000aaaa'; get diagnostics n=row_count; insert into res values ('overseer','delete refused', n=0,'rows='||n);
 reset role; end $$;
select case when bool_and(ok) then 'ALL PASS' else 'FAIL' end verdict, count(*) filter (where ok) pass, count(*) filter (where not ok) fail from res;
select who, what, detail from res where not ok;
