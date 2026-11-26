-- A throwaway model of Supabase Storage as it is on LIVE (read 2026-11-25 PT): the buckets table, the objects table with
-- row security, the 28 policies on storage.objects exactly as live lists them, the delete-protection trigger, and enough of
-- public.user_profile / functional_assignment for the two finance predicates. Every policy below is copied from
-- pg_policies; the helper functions other than the finance pair are stubs (they only matter for buckets this change does
-- not touch, and they answer the same before and after).
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;

create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
create or replace function auth.uid() returns uuid language sql stable as
$$ select coalesce(nullif(current_setting('test.uid', true), ''), nullif(current_setting('request.jwt.claim.sub', true), ''))::uuid $$;

create table public.user_profile (id uuid primary key, email text, is_active boolean default true, role text, is_admin boolean default false,
  department text, departments jsonb, tab_access jsonb);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles jsonb);
create table public.finance_access_grant (user_id uuid, starts_on date, expires_on date, revoked_at timestamptz);
create or replace function public.normalize_role(r text) returns text language sql immutable as $$ select r $$;

-- LIVE bodies (read 2026-11-24 / 2026-11-25), unchanged:
create or replace function public.has_finance_access() returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from user_profile up where up.id = auth.uid() and up.is_active
      and (up.role = 'admin' or up.department = 'accounting' or up.departments ? 'accounting'))
  or exists (select 1 from finance_access_grant g join user_profile up on up.id = g.user_id and up.is_active
    where g.user_id = auth.uid() and g.revoked_at is null
      and (now() at time zone 'America/Los_Angeles')::date between g.starts_on and g.expires_on);
$$;
create or replace function public.can_use_billing_money_tables() returns boolean language sql stable security definer set search_path to 'public' as $$
  select public.has_finance_access()
      or exists (select 1 from user_profile up left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid() and up.is_active
       and ( normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager')
          or normalize_role(fa.assigned_role) in ('accounting_manager','resident_services_coordinator')
          or coalesce(fa.additional_roles, '[]'::jsonb) ?| array['accounting_manager','resident_services_coordinator']
          or exists (select 1 from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok where tok = 'Finance' or tok like 'Bank Activity%')
          or (fa.assigned_role is null and up.role = 'admin')));
$$;
-- Stubs for the helpers used only by policies on buckets this change does not touch:
create or replace function public._is_bank_statement_leadership() returns boolean language sql stable as $$ select false $$;
create or replace function public.is_facility_licensing_access() returns boolean language sql stable as $$ select false $$;
create or replace function public.can_record_weekly_insurance_check() returns boolean language sql stable as $$ select false $$;
create or replace function public.is_weekly_insurance_spot_checker() returns boolean language sql stable as $$ select false $$;
create or replace function public.is_legal_exec() returns boolean language sql stable as $$ select false $$;
create or replace function public.is_licensing_access() returns boolean language sql stable as $$ select false $$;
create or replace function public.is_exec_projects_access() returns boolean language sql stable as $$ select false $$;
create or replace function public.is_exec_or_home_director() returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
                  where up.id = auth.uid() and up.is_active and fa.assigned_role in ('executive_director','app_manager','home_director')) $$;

create schema if not exists storage;
create table storage.buckets (id text primary key, name text, owner uuid, created_at timestamptz default now(), updated_at timestamptz default now(),
  public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid,
  created_at timestamptz default now(), updated_at timestamptz default now(), metadata jsonb, unique (bucket_id, name));
create or replace function storage.foldername(name text) returns text[] language plpgsql immutable as $$
declare _parts text[]; begin select string_to_array(name, '/') into _parts; return _parts[1:array_length(_parts,1)-1]; end $$;
create or replace function storage.update_updated_at_column() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
create trigger update_objects_updated_at before update on storage.objects for each row execute function storage.update_updated_at_column();
create or replace function storage.protect_delete() returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('storage.allow_delete_query', true), 'false') != 'true' then
    raise exception 'Direct deletion from storage tables is not allowed. Use the Storage API instead.' using hint = 'This prevents accidental data loss from orphaned objects.', errcode = '42501';
  end if;
  return null;
end $$;
create trigger protect_objects_delete before delete on storage.objects for each statement execute function storage.protect_delete();

-- Live: public buckets (13) + private buckets (10), file limits as read.
insert into storage.buckets (id, name, public, file_size_limit) values
 ('billing-documents','billing-documents',true,null),('call-recordings','call-recordings',true,null),('care-home-activity','care-home-activity',true,null),
 ('care-home-files','care-home-files',true,null),('communication-attachments','communication-attachments',true,26214400),('discharge-paperwork','discharge-paperwork',true,null),
 ('facility-images','facility-images',true,null),('ivr-audio','ivr-audio',true,null),('kb-images','kb-images',true,null),('resident-consent','resident-consent',true,null),
 ('resident-documents','resident-documents',true,null),('resident-photos','resident-photos',true,null),('user-profile-photos','user-profile-photos',true,null),
 ('bank-statements','bank-statements',false,26214400),('document-templates','document-templates',false,null),('facility-documents','facility-documents',false,null),
 ('insurance-check-proofs','insurance-check-proofs',false,5242880),('invoices','invoices',false,null),('legal-documents','legal-documents',false,52428800),
 ('licensing-documents','licensing-documents',false,52428800),('permit-documents','permit-documents',false,52428800),
 ('resident-sensitive-documents','resident-sensitive-documents',false,10485760),('staff-sensitive-documents','staff-sensitive-documents',false,10485760),
 ('support-attachments','support-attachments',false,26214400),('timesheets','timesheets',false,null);

alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated, service_role;
grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated;
grant execute on all functions in schema public to anon, authenticated;
grant execute on all functions in schema storage to anon, authenticated;

-- The 28 policies on storage.objects, copied from pg_policies (live, 2026-11-25 PT).
create policy app_buckets_all on storage.objects for all to authenticated
  using (bucket_id = any (array['resident-documents','care-home-files','discharge-paperwork','care-home-activity','resident-photos','resident-consent','facility-images','facility-documents','billing-documents','ivr-audio','call-recordings']))
  with check (bucket_id = any (array['resident-documents','care-home-files','discharge-paperwork','care-home-activity','resident-photos','resident-consent','facility-images','facility-documents','billing-documents','ivr-audio','call-recordings']));
create policy bank_statements_authenticated_insert on storage.objects for insert to authenticated with check (bucket_id = 'bank-statements' and has_finance_access());
create policy bank_statements_authenticated_read on storage.objects for select to authenticated using (bucket_id = 'bank-statements' and has_finance_access());
create policy bank_statements_leadership_delete on storage.objects for delete to authenticated using (bucket_id = 'bank-statements' and _is_bank_statement_leadership());
create policy comm_attachments_auth_all on storage.objects for all to authenticated using (bucket_id = 'communication-attachments') with check (bucket_id = 'communication-attachments');
create policy document_templates_authenticated_read on storage.objects for select to authenticated using (bucket_id = 'document-templates');
create policy facility_documents_auth_delete on storage.objects for delete to authenticated using (bucket_id = 'facility-documents');
create policy facility_documents_auth_insert on storage.objects for insert to authenticated with check (bucket_id = 'facility-documents');
create policy facility_documents_auth_read on storage.objects for select to authenticated using (bucket_id = 'facility-documents');
create policy facility_documents_auth_update on storage.objects for update to authenticated using (bucket_id = 'facility-documents');
create policy facility_documents_licensing_visit_access on storage.objects as restrictive for all to authenticated
  using (bucket_id is distinct from 'facility-documents' or (storage.foldername(name))[2] is distinct from 'licensing_visit' or is_facility_licensing_access())
  with check (bucket_id is distinct from 'facility-documents' or (storage.foldername(name))[2] is distinct from 'licensing_visit' or is_facility_licensing_access());
create policy insurance_check_proofs_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'insurance-check-proofs' and can_record_weekly_insurance_check() and name ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp)$');
create policy insurance_check_proofs_select on storage.objects for select to authenticated using (bucket_id = 'insurance-check-proofs' and (can_record_weekly_insurance_check() or is_weekly_insurance_spot_checker()));
create policy kb_images_leadership_delete on storage.objects for delete to authenticated using (bucket_id = 'kb-images' and is_exec_or_home_director());
create policy kb_images_leadership_update on storage.objects for update to authenticated using (bucket_id = 'kb-images' and is_exec_or_home_director()) with check (bucket_id = 'kb-images' and is_exec_or_home_director());
create policy kb_images_leadership_write on storage.objects for insert to authenticated with check (bucket_id = 'kb-images' and is_exec_or_home_director());
create policy kb_images_public_read on storage.objects for select to public using (bucket_id = 'kb-images');
create policy legal_documents_exec_insert on storage.objects for insert to authenticated with check (bucket_id = 'legal-documents' and is_legal_exec());
create policy legal_documents_exec_select on storage.objects for select to authenticated using (bucket_id = 'legal-documents' and is_legal_exec());
create policy licensing_documents_access_insert on storage.objects for insert to authenticated with check (bucket_id = 'licensing-documents' and is_licensing_access());
create policy licensing_documents_access_select on storage.objects for select to authenticated using (bucket_id = 'licensing-documents' and is_licensing_access());
create policy permit_documents_exec_insert on storage.objects for insert to authenticated with check (bucket_id = 'permit-documents' and is_exec_projects_access());
create policy permit_documents_exec_select on storage.objects for select to authenticated using (bucket_id = 'permit-documents' and is_exec_projects_access());
create policy profile_photos_delete on storage.objects for delete to authenticated using (bucket_id = 'user-profile-photos');
create policy profile_photos_insert on storage.objects for insert to authenticated with check (bucket_id = 'user-profile-photos');
create policy profile_photos_read on storage.objects for select to authenticated using (bucket_id = 'user-profile-photos');
create policy profile_photos_update on storage.objects for update to authenticated using (bucket_id = 'user-profile-photos') with check (bucket_id = 'user-profile-photos');
create policy support_attachments_auth_all on storage.objects for all to authenticated using (bucket_id = 'support-attachments') with check (bucket_id = 'support-attachments');

-- One login per seat (ids fixed so the proof can name them).
create or replace function pg_temp.mk(p_n int, p_email text, p_role text, p_active boolean default true, p_platform text default 'user') returns void language plpgsql as $$
declare v_id uuid := ('00000000-0000-0000-0000-0000000000' || lpad(p_n::text, 2, '0'))::uuid;
begin
  insert into auth.users(id) values (v_id);
  insert into public.user_profile(id, email, is_active, role) values (v_id, p_email, p_active, p_platform);
  if p_role is not null then insert into public.functional_assignment(user_email, assigned_role) values (p_email, p_role); end if;
end $$;
select pg_temp.mk(1, 'finance@x.test',   'accounting_manager');
select pg_temp.mk(2, 'exec@x.test',      'executive_director');
select pg_temp.mk(3, 'placement@x.test', 'placement_agent');
select pg_temp.mk(4, 'caregiver@x.test', 'caregiver');
select pg_temp.mk(5, 'caregiver-off@x.test', 'caregiver', false);
select pg_temp.mk(6, 'norole@x.test',    null);
select pg_temp.mk(7, 'homedir@x.test',   'home_director');
select pg_temp.mk(8, 'appmgr@x.test',    'app_manager', true, 'admin');
