-- Local-only stubs (throwaway PG16). Column sets are the ones the migration uses; helper bodies are simplified stand-ins
-- (auth.uid() reads a session setting; an overseer's homes are the rows in overseer_home).
create role anon; create role authenticated; create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant usage on schema auth to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;
create table public.user_profile (id uuid primary key, email text, is_active boolean, exclude_from_task_assignment boolean, created_at timestamptz default now());
create table public.functional_assignment (user_email text, assigned_role text);
create table public.facility (id uuid primary key, status text, facility_type text, home_number text);
create table public.pharmacy (id uuid primary key, name text, is_active boolean);
create table public.resident (id uuid primary key, first_name text, last_name text, status text, is_soft_deleted boolean, notes text,
  pharmacy_id uuid references public.pharmacy(id), pharmacy_other_name text, pharmacy_other_address text, pharmacy_other_phone text,
  pharmacy_other_fax text, pharmacy_other_email text,
  constraint resident_pharmacy_other_name_not_blank check (pharmacy_other_name is null or btrim(pharmacy_other_name) <> ''),
  constraint resident_pharmacy_other_only_without_pharmacy check (pharmacy_id is null or (pharmacy_other_name is null and pharmacy_other_address is null
    and pharmacy_other_phone is null and pharmacy_other_fax is null and pharmacy_other_email is null)));
create table public.room (id uuid primary key, facility_id uuid);
create table public.bed (id uuid primary key, room_id uuid);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid, status text);
create table public.task (id uuid primary key default gen_random_uuid(), title text, description text, acceptance_criteria text, due_date date,
  priority text, source text, task_type text, assigned_to uuid, assigned_by uuid, reviewer_id uuid, status text, source_entity_type text,
  source_entity_id uuid, facility_id uuid, last_activity_at timestamptz, closed_at timestamptz, review_note text, created_at timestamptz default clock_timestamp());
create table public.task_event (task_id uuid, event text, from_status text, to_status text, actor_id uuid, detail text);
create table public.overseer_home (user_id uuid, facility_id uuid);
create function public.normalize_role(text) returns text language sql as $$ select lower($1) $$;
create function public.add_work_days(d date, n int) returns date language sql as $$ select d + n $$;
create function public.appointment_task_overseer(f uuid) returns uuid language sql as $$
  select case when count(*) = 1 then min(user_id::text)::uuid end from public.overseer_home where facility_id = f $$;
create function public.overseer__duty_homes(p uuid) returns table (facility_id uuid, home_number text, home_name text) language sql as $$
  select f.id, f.home_number, 'Home ' || f.home_number from public.overseer_home o join public.facility f on f.id = o.facility_id where o.user_id = p $$;
create function public.overseer__is_overseer() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                  where up.id = auth.uid() and up.is_active and fa.assigned_role = 'home_overseer') $$;
create function public.overseer_can_access_resident(p text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.overseer__is_overseer() and exists (
    select 1 from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active'
      join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
     where r.id::text = p and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false
       and rm.facility_id in (select facility_id from public.overseer_home where user_id = auth.uid())) $$;

-- Seed: overseer A (homes 11 and 12), overseer B (home 12 too, so 12 is shared), overseer C (home 5, test home),
-- a Team Lead (not an overseer). Home 11: Ann (no pharmacy), Bob (no pharmacy), Cal (already has one), Dee (discharged).
insert into public.user_profile (id, email, is_active) values
  ('00000000-0000-0000-0000-0000000000a1', 'a@x', true),
  ('00000000-0000-0000-0000-0000000000b1', 'b@x', true),
  ('00000000-0000-0000-0000-0000000000c1', 'c@x', true),
  ('00000000-0000-0000-0000-0000000000d1', 'tl@x', true),
  ('00000000-0000-0000-0000-0000000000e1', 'boss@x', true);
insert into public.functional_assignment values ('a@x','home_overseer'), ('b@x','home_overseer'), ('c@x','home_overseer'),
  ('tl@x','compliance_manager'), ('boss@x','app_manager');
insert into public.facility values
  ('00000000-0000-0000-0000-000000000011','active','main','11'),
  ('00000000-0000-0000-0000-000000000012','active','main','12'),
  ('00000000-0000-0000-0000-000000000005','active','main','5');
insert into public.overseer_home values
  ('00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000011'),
  ('00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000012'),
  ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-000000000012'),
  ('00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-000000000005');
insert into public.pharmacy values
  ('00000000-0000-0000-0000-00000000f001','Waterfront Pharmacy',true),
  ('00000000-0000-0000-0000-00000000f002','Old Drug',false);
insert into public.room values ('00000000-0000-0000-0000-0000000001a1','00000000-0000-0000-0000-000000000011'),
  ('00000000-0000-0000-0000-0000000001a2','00000000-0000-0000-0000-000000000012'),
  ('00000000-0000-0000-0000-0000000001a5','00000000-0000-0000-0000-000000000005');
insert into public.bed values ('00000000-0000-0000-0000-0000000002a1','00000000-0000-0000-0000-0000000001a1'),
  ('00000000-0000-0000-0000-0000000002a2','00000000-0000-0000-0000-0000000001a2'),
  ('00000000-0000-0000-0000-0000000002a5','00000000-0000-0000-0000-0000000001a5');
insert into public.resident (id, first_name, last_name, status, notes, pharmacy_id) values
  ('00000000-0000-0000-0000-0000000003a1','Ann','Avery','active','keep me',null),
  ('00000000-0000-0000-0000-0000000003a2','Bob','Baker','active',null,null),
  ('00000000-0000-0000-0000-0000000003a3','Cal','Cole','active',null,'00000000-0000-0000-0000-00000000f001'),
  ('00000000-0000-0000-0000-0000000003a4','Dee','Dunn','discharged',null,null),
  ('00000000-0000-0000-0000-0000000003b1','Eve','Ellis','active',null,null),
  ('00000000-0000-0000-0000-0000000003c1','Fay','Fox','active',null,null);
insert into public.assignment (resident_id, bed_id, status) values
  ('00000000-0000-0000-0000-0000000003a1','00000000-0000-0000-0000-0000000002a1','active'),
  ('00000000-0000-0000-0000-0000000003a2','00000000-0000-0000-0000-0000000002a1','active'),
  ('00000000-0000-0000-0000-0000000003a3','00000000-0000-0000-0000-0000000002a1','active'),
  ('00000000-0000-0000-0000-0000000003a4','00000000-0000-0000-0000-0000000002a1','ended'),
  ('00000000-0000-0000-0000-0000000003b1','00000000-0000-0000-0000-0000000002a2','active'),
  ('00000000-0000-0000-0000-0000000003c1','00000000-0000-0000-0000-0000000002a5','active');
grant select, update on public.resident to authenticated;
