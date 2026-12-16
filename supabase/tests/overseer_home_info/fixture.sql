-- Throwaway-cluster fixture: live's care_home / facility shape and the pre-migration overseer policies (20261203155000).
create role authenticated nologin; create role anon nologin;
create schema if not exists public; grant usage on schema public to authenticated;
create function public.overseer_lock_applies() returns boolean language sql stable as $$ select coalesce(current_setting('test.overseer', true), '') = 'on' $$;
create function public.overseer_home_facility_ok(p uuid) returns boolean language sql stable as $$ select p::text = any (string_to_array(coalesce(current_setting('test.homes', true), ''), ',')) $$;
create table public.facility (id uuid primary key, name text, address text, phone text, care_home_license_number text, updated_at timestamptz default now());
create table public.care_home (id text primary key, facility_id uuid, name text, address text, admin_staff text, notes text, region text, compliance_score numeric, updated_at timestamptz default now());
create function public.touch() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
create trigger trg_facility_updated before update on public.facility for each row execute function public.touch();
alter table public.facility enable row level security; alter table public.care_home enable row level security;
create policy authenticated_all on public.facility for all to authenticated using (true) with check (true);
create policy authenticated_all on public.care_home for all to authenticated using (true) with check (true);
create policy care_home_overseer_home_lock on public.care_home as restrictive for all to authenticated using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(facility_id)) with check (not (select public.overseer_lock_applies()));
create policy care_home_overseer_no_delete on public.care_home as restrictive for delete to authenticated using (not (select public.overseer_lock_applies()));
create policy facility_overseer_home_lock on public.facility as restrictive for all to authenticated using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(id)) with check (not (select public.overseer_lock_applies()));
create policy facility_overseer_no_delete on public.facility as restrictive for delete to authenticated using (not (select public.overseer_lock_applies()));
grant select, insert, update, delete on public.facility, public.care_home to authenticated;
insert into public.facility values ('11111111-1111-1111-1111-111111111111','Home A','1 A St','111','L1'), ('22222222-2222-2222-2222-222222222222','Home B','2 B St','222','L2');
insert into public.care_home (id, facility_id, name, address) values ('chA','11111111-1111-1111-1111-111111111111','Home A','1 A St'), ('chB','22222222-2222-2222-2222-222222222222','Home B','2 B St');
