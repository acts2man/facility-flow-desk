-- Throwaway-cluster fixture ONLY (supabase/tests/mar_check/run_local.sh). Never run this against live.
-- It stands in for what the MAR check migration reads. The Slice 1 helpers and the Slice 1 task guard are NOT written here:
-- the runner extracts their real text from the Slice 1 migration, so the proof runs against the real definitions.
\set ON_ERROR_STOP on
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', ''))::uuid
$$;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create table public.user_profile (id uuid primary key default gen_random_uuid(), email text, is_active boolean default true,
  role text, tab_access jsonb default '[]'::jsonb, created_at timestamptz not null default now());
create table public.functional_assignment (user_email text, assigned_role text, created_at timestamptz not null default now());
create or replace function public.normalize_role(r text) returns text language sql immutable as $$ select lower(btrim(r)) $$;
create or replace function public.effective_actor_uuid(p uuid default null) returns uuid language sql stable as $$ select p $$;
create table public.facility (id uuid primary key default gen_random_uuid(), name text not null, llc_id text not null, home_number text, facility_type text, status text not null default 'active' check (status in ('active','inactive')));
insert into public.facility (name, llc_id, home_number, facility_type) values ('#31 Test Home One', 'LLC-T', '31', 'main'), ('#32 Test Home Two', 'LLC-T', '32', 'main');
create table public.room (id uuid primary key default gen_random_uuid(), facility_id uuid not null, room_number text not null);
create table public.bed (id uuid primary key default gen_random_uuid(), room_id uuid not null, bed_label text not null);
create table public.resident (id uuid primary key default gen_random_uuid(), first_name text not null, last_name text not null, date_of_birth date not null, resident_match_key text not null, status text not null default 'new' check (status in ('new','placed','hospitalized','er','discharged','voluntary_left','evicted','deceased','archived','active','pending')), is_soft_deleted boolean default false);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid not null, bed_id uuid not null, start_date date not null, end_date date, status text not null default 'active' check (status in ('active','reserved','hold','completed')));
create table public.resident_hold_event (id uuid primary key default gen_random_uuid(), resident_id uuid not null, hold_start timestamptz not null, status text not null default 'active' check (status in ('active','returned','closed')),
  hold_reason text check (hold_reason in ('emergency_room','admitted_hospital','discharged_snf','awol_elopement','signed_out_self','returned','other')));
create table public.user_facility_access (user_id uuid, user_email text, facility_id uuid);
create table public.holidays (holiday_date date primary key);
insert into public.holidays values (date '2026-12-25'), (date '2027-01-01');
create table public.overseer_practice_access (user_id uuid primary key, added_by uuid, added_at timestamptz not null default now());
create table public.overseer_portal_settings (key text primary key, value text not null, updated_at timestamptz not null default now(), updated_by uuid);
create table public.task (id uuid primary key default gen_random_uuid(), task_type text, title text, description text, acceptance_criteria text,
  due_date date, assigned_to uuid, assigned_by uuid, reviewer_id uuid, priority text, source text, status text, facility_id uuid,
  source_entity_id text, created_at timestamptz not null default now());
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid, event text, to_status text, actor_id uuid, detail text,
  created_at timestamptz not null default now());
-- the live alert table, reduced to the columns the MAR check writes, with the same partial unique index the walkthrough relies on
create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text, assigned_role text,
  notify_roles text[], assigned_to_user_id text, facility_id uuid, triggered_at timestamptz, resolved_at timestamptz, context_key text,
  title text, description text, source_entity_type text, source_entity_id text);
create unique index system_alert_context_key_open on public.system_alert (context_key) where resolved_at is null;
-- S1 owns this table (contract section 2). Only the two rules S7 reads are seeded here.
create table public.overseer_rule (key text primary key, value jsonb not null, note text, updated_at timestamptz default now(), updated_by uuid);
insert into public.overseer_rule (key, value) values
  ('rhythm.mar_check', '{"weekday":3,"window_start_weekday":2,"holiday_shift":"next","late1":1,"late2":2}'),
  ('mar_check_first_week', '"2026-12-07"');
-- eight active logins to borrow
insert into public.user_profile (email) select 'user' || g || '@test.invalid' from generate_series(1, 8) g;

-- ── the REAL duplicate-person guard, copied from live (read 2026-12-03), so the local run refuses what live refuses ──
-- Added after the first live attempt stopped on `guard_duplicate_person` ("Possible duplicate person") because two proof residents
-- shared a last name and a date of birth. Without this block the local cluster accepted that fixture.
create extension if not exists pg_trgm;
create extension if not exists fuzzystrmatch;
alter table public.resident add column discharge_date date, add column assigned_facility_id uuid, add column source_lead_id uuid,
  add column duplicate_override_reason text, add column duplicate_override_matches jsonb, add column duplicate_override_by uuid, add column duplicate_override_at timestamptz;
alter table public.assignment add column created_at timestamptz not null default now();
create table public.lead (id uuid primary key default gen_random_uuid(), first_name text, last_name text, date_of_birth date, status text, converted_resident_id uuid);
create or replace function public.dup_norm_name(p text) returns text language sql immutable set search_path = public as $f$
  select btrim(regexp_replace(regexp_replace(regexp_replace(lower(translate(coalesce(p, ''),
    'ÁÀÂÄÃÅáàâäãåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÖÕØóòôöõøÚÙÛÜúùûüÑñÇçÝýÿ','AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOOooooooUUUUuuuuNnCcYyy')),
    '[''’`.]', '', 'g'), '[^a-z -]', ' ', 'g'), '\s+', ' ', 'g')) $f$;
create or replace function public.dup_name_parts(p text) returns text[] language sql immutable set search_path = public as $f$
  select coalesce(array_agg(t.part order by t.ord), '{}'::text[])
  from regexp_split_to_table(public.dup_norm_name(p), '[\s-]+') with ordinality as t(part, ord)
  where length(t.part) >= 2 and t.part <> all (array['de','del','la','las','los','da','das','do','dos','di','du','van','von','der','den','le','st','jr','sr','ii','iii','iv']) $f$;
create or replace function public.dup_name_score(a text, b text) returns numeric language sql stable set search_path = public as $f$
  select case when coalesce(a, '') = '' or coalesce(b, '') = '' then 0::numeric
    else greatest(case when a = b then 1 else 0 end, similarity(a, b),
      case when dmetaphone(a) <> '' and dmetaphone(a) = dmetaphone(b) then 0.85 else 0 end,
      case when least(length(a), length(b)) >= 4 and levenshtein(left(a, 255), left(b, 255)) <= 2 then 0.80 else 0 end)::numeric end $f$;
create or replace function public.dup_token_hit(a text, b text) returns boolean language sql stable set search_path = public as $f$
  select coalesce(a, '') <> '' and coalesce(b, '') <> '' and (a = b or (dmetaphone(a) <> '' and dmetaphone(a) = dmetaphone(b))) $f$;
create or replace function public.dup_match_list(p_matches jsonb) returns text language sql immutable set search_path = public as $f$
  select string_agg((m->>'display_name') || ' (DOB ' || coalesce(m->>'date_of_birth', 'unknown') || ', '
    || case when m->>'kind' = 'lead' then 'open lead — ' || coalesce(m->>'home_or_stage', 'lead')
            when m->>'status' = 'active' then 'active resident' || coalesce(' at ' || (m->>'home_or_stage'), '')
            when m->>'status' = 'discharged' then 'discharged' || coalesce(' ' || (m->>'discharge_date'), '') || coalesce(' from ' || (m->>'home_or_stage'), '')
            else coalesce(m->>'status', 'unknown') || ' resident' || coalesce(' at ' || (m->>'home_or_stage'), '') end || ')', '; ' order by ord)
  from jsonb_array_elements(coalesce(p_matches, '[]'::jsonb)) with ordinality as t(m, ord) $f$;
create or replace function public.find_possible_duplicate_people(p_first text, p_last text, p_dob date default null, p_exclude_kind text default null, p_exclude_id uuid default null)
returns table(kind text, id uuid, display_name text, date_of_birth date, status text, home_or_stage text, discharge_date date, match_score numeric, match_reasons text[], strong boolean)
language sql stable set search_path = public as $f$
with me as (
  select public.dup_norm_name(p_first) as f, split_part(public.dup_norm_name(p_first), ' ', 1) as ft, public.dup_norm_name(p_last) as l,
         public.dup_name_parts(p_last) as lp, p_dob as d
), people as (
  select 'resident'::text as kind, r.id, r.first_name, r.last_name, r.date_of_birth, r.status, r.discharge_date,
         coalesce(h.name, case when h.has_any is null then (select f.name from facility f where f.id = r.assigned_facility_id) end) as home_or_stage
  from resident r
  left join lateral (
    select f.name, true as has_any from assignment a join bed b on b.id = a.bed_id join room rm on rm.id = b.room_id join facility f on f.id = rm.facility_id
    where a.resident_id = r.id order by (a.status = 'active') desc, coalesce(a.end_date, a.start_date) desc nulls last, a.created_at desc limit 1
  ) h on true
  where coalesce(r.is_soft_deleted, false) = false and not coalesce(p_exclude_kind = 'resident' and r.id = p_exclude_id, false)
  union all
  select 'lead'::text, ld.id, ld.first_name, ld.last_name, ld.date_of_birth, ld.status, null::date, initcap(replace(coalesce(ld.status, 'lead'), '_', ' '))
  from lead ld where coalesce(ld.status, '') not in ('placed', 'closed_lost') and ld.converted_resident_id is null
    and not coalesce(p_exclude_kind = 'lead' and ld.id = p_exclude_id, false)
), cand as (
  select p.*, public.dup_norm_name(p.first_name) as cf, split_part(public.dup_norm_name(p.first_name), ' ', 1) as cft,
         public.dup_norm_name(p.last_name) as cl, public.dup_name_parts(p.last_name) as clp from people p
), scored as (
  select c.*, me.f, me.ft, me.l, me.lp, me.d,
    greatest(public.dup_name_score(c.cf, me.f), public.dup_name_score(c.cft, me.ft)) as first_sc,
    greatest(public.dup_name_score(c.cl, me.l), coalesce((select max(public.dup_name_score(x, y)) from unnest(c.clp) x, unnest(me.lp) y), 0)) as last_sc,
    public.dup_token_hit(c.cft, me.ft) as first_tok_hit,
    coalesce((select bool_or(public.dup_token_hit(x, y)) from unnest(c.clp) x, unnest(me.lp) y), false) as last_part_hit,
    case when me.d is null or c.date_of_birth is null then 0.50 when c.date_of_birth = me.d then 1.00
         when extract(month from c.date_of_birth) = extract(month from me.d) and extract(day from c.date_of_birth) = extract(day from me.d) then 0.75
         when extract(year from c.date_of_birth) = extract(year from me.d) and extract(month from c.date_of_birth) = extract(month from me.d) then 0.70
         when abs(c.date_of_birth - me.d) <= 3 then 0.65 else 0.00 end::numeric as dob_sc
  from cand c cross join me where me.f <> '' or me.l <> ''
), judged as (
  select s.*, round(s.last_sc * 0.40 + s.first_sc * 0.30 + s.dob_sc * 0.30, 3) as score, round((s.last_sc * 0.40 + s.first_sc * 0.30) / 0.70, 3) as name_score from scored s
), flagged as (
  select j.*, case when j.d is not null and j.date_of_birth is not null then (j.date_of_birth = j.d and (j.first_tok_hit or j.last_part_hit)) or j.score >= 0.75
                   else j.name_score >= 0.85 end as is_strong from judged j
)
select x.kind, x.id, btrim(regexp_replace(coalesce(x.first_name, '') || ' ' || coalesce(x.last_name, ''), '\s+', ' ', 'g')), x.date_of_birth, x.status, x.home_or_stage,
       x.discharge_date, x.score, array[]::text[], x.is_strong
from flagged x where x.score >= 0.55 or x.is_strong order by x.is_strong desc, x.score desc, 3 limit 10;
$f$;
create or replace function public.guard_duplicate_person() returns trigger language plpgsql security definer set search_path = public as $f$
declare v_kind text := case when TG_TABLE_NAME = 'lead' then 'lead' else 'resident' end; v_source_lead uuid; v_matches jsonb;
        v_reason text := nullif(btrim(coalesce(NEW.duplicate_override_reason, '')), '');
begin
  if lower(coalesce(current_setting('app.suppress_duplicate_check', true), '')) in ('on', '1', 'true', 'yes') then return NEW; end if;
  if v_kind = 'resident' then v_source_lead := nullif(to_jsonb(NEW)->>'source_lead_id', '')::uuid; end if;
  select coalesce(jsonb_agg(jsonb_build_object('kind', m.kind, 'id', m.id, 'display_name', m.display_name, 'date_of_birth', m.date_of_birth, 'status', m.status,
           'home_or_stage', m.home_or_stage, 'discharge_date', m.discharge_date, 'match_score', m.match_score, 'match_reasons', to_jsonb(m.match_reasons)) order by m.match_score desc), '[]'::jsonb)
    into v_matches
  from public.find_possible_duplicate_people(NEW.first_name, NEW.last_name, NEW.date_of_birth, v_kind, NEW.id) m
  where m.strong and not (m.kind = 'lead' and m.id is not distinct from v_source_lead);
  if jsonb_array_length(v_matches) = 0 then
    NEW.duplicate_override_reason := null; NEW.duplicate_override_matches := null; NEW.duplicate_override_by := null; NEW.duplicate_override_at := null; return NEW;
  end if;
  if v_reason is null then
    raise exception using errcode = 'check_violation', message = 'Possible duplicate person: ' || public.dup_match_list(v_matches)
      || '. Open the existing record, or confirm this is a different person and give a reason.', detail = v_matches::text, hint = 'duplicate_person';
  end if;
  return NEW;
end; $f$;
create trigger trg_resident_duplicate_person_guard before insert on public.resident for each row execute function public.guard_duplicate_person();
