-- LOCAL THROWAWAY DATABASE ONLY. NEVER SEND THIS TO THE LIVE DATABASE.
-- The local mock lacks some tables that exist on live, and has no row security on most tables. This file adds just enough of them (stub columns, an
-- "authenticated_all" policy like live's) for the B3 proof to run end to end. The live proof uses the real tables and needs none of this.
create or replace function public.is_facility_licensing_access() returns boolean language plpgsql stable as $$
begin return coalesce(public.overseer__role() in ('executive_director','app_manager','home_director','compliance_manager','office_manager'), false); end $$;
create or replace function public.can_administer_user_accounts() returns boolean language plpgsql stable as $$
begin return coalesce(public.overseer__role() in ('app_manager'), false); end $$;
create table if not exists public.care_home (id uuid primary key default gen_random_uuid(), facility_id uuid, name text);
create table if not exists public.facility_document (id uuid primary key default gen_random_uuid(), facility_id uuid, entity_type text);
create table if not exists public.facility_license (id uuid primary key default gen_random_uuid(), facility_id uuid, license_number text);
create table if not exists public.facility_licensing_visit (id uuid primary key default gen_random_uuid(), facility_id uuid, note text);
create table if not exists public.resident_stay (id uuid primary key default gen_random_uuid(), resident_id uuid, is_current boolean);
create table if not exists public.move_history (id uuid primary key default gen_random_uuid(), resident_id uuid, note text);
alter table public.functional_assignment add column if not exists care_home_id text;
do $p$
declare t text; f record; n int := 0;
begin
  for f in select id from public.facility where facility_type = 'main' and status = 'active' and home_number ~ '^\d+$' order by home_number::int loop
    n := n + 1;
    insert into public.care_home (facility_id, name) select f.id, 'mock home ' || n where not exists (select 1 from public.care_home where facility_id = f.id);
  end loop;
  insert into public.resident_stay (resident_id, is_current) select id, true from public.resident where status = 'active' and not exists (select 1 from public.resident_stay) limit 20;
  insert into public.move_history (resident_id, note) select id, 'mock' from public.resident where status = 'active' and not exists (select 1 from public.move_history) limit 10;
  foreach t in array array['care_home','facility','facility_document','facility_license','facility_licensing_visit','user_facility_access','functional_assignment','assignment',
      'resident_contact','resident_transportation','resident_transportation_profile','lic602_record','lic603_record','lic625_record','resident_stay','move_history'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant all on public.%I to authenticated', t);
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and permissive = 'PERMISSIVE' and policyname = 'authenticated_all') then
      if t in ('facility_license', 'facility_licensing_visit') then
        execute format('create policy authenticated_all on public.%I as permissive for all to authenticated using (public.is_facility_licensing_access()) with check (public.is_facility_licensing_access())', t);
      elsif t = 'user_facility_access' then
        execute 'create policy authenticated_all on public.user_facility_access as permissive for select to authenticated using (true)';
        execute 'create policy ufa_write on public.user_facility_access as permissive for all to authenticated using (public.can_administer_user_accounts()) with check (public.can_administer_user_accounts())';
      else
        execute format('create policy authenticated_all on public.%I as permissive for all to authenticated using (true) with check (true)', t);
      end if;
    end if;
  end loop;
end $p$;
-- a second bed in each home so the "move within her own home" test can run
insert into public.bed select (jsonb_populate_record(null::public.bed, jsonb_set(to_jsonb(b), '{id}', to_jsonb(gen_random_uuid()::text)))).*
from (select distinct on (rm.facility_id) b.* from public.bed b join public.room rm on rm.id = b.room_id order by rm.facility_id, b.id) b;
