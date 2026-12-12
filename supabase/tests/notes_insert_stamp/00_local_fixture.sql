-- Throwaway fixture for 20261212115000_notes_insert_stamp.sql (local cluster only; the LIVE proof is assemble.sh).
-- Reproduces the live state BEFORE the migration, read from live 2026-12-12 after #1467: the three tables with their columns, FKs and CHECK; RLS
-- (select / insert true for authenticated, the two restrictive overseer policies on resident_note, no update policy); authenticated holds
-- SELECT / INSERT / DELETE only; the note helpers with the SAME bodies and the SAME grants as live (EXECUTE revoked from authenticated);
-- user_profile with authenticated_all. The two SECURITY DEFINER writers are the real note_duplicate_override_resident() body, and a stand-in with
-- the same INSERT statement as resident_note_sync_approval_task() (the real one needs live-only task / approval objects; the live proof runs the real one).
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
alter default privileges in schema public grant execute on functions to public;   -- PostgreSQL's default, as on live before a revoke
grant usage on schema public to anon, authenticated, service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;

create table user_profile (id uuid primary key, email text, first_name text, last_name text, role text, is_active boolean default true);
create table functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles jsonb default '[]'::jsonb);
create table resident (id uuid primary key default gen_random_uuid(), first_name text, last_name text, llc_id text, status text default 'active', is_soft_deleted boolean default false,
  duplicate_override_reason text, duplicate_override_matches jsonb, duplicate_override_by uuid, duplicate_override_at timestamptz);
create table room (id uuid primary key default gen_random_uuid(), facility_id uuid);
create table bed (id uuid primary key default gen_random_uuid(), room_id uuid references room(id));
create table assignment (id uuid primary key default gen_random_uuid(), resident_id uuid references resident(id) on delete cascade, bed_id uuid references bed(id), status text default 'active');
create table overseer_home (user_id uuid, facility_id uuid);
create table task (id uuid primary key default gen_random_uuid(), resident_id uuid, task_type text, assigned_by uuid, assigned_to uuid);
create table task_comment (id uuid primary key default gen_random_uuid(), task_id uuid, author_id uuid, body text);

create function public.normalize_role(p text) returns text language sql immutable as $$
  select case p when 'care_home_admin' then 'home_admin' when 'care_home_director' then 'home_director' when 'care_home_staff' then 'caregiver' else p end; $$;
create function public.overseer_lock_applies() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                  where up.id = auth.uid() and public.normalize_role(fa.assigned_role) = 'home_overseer') $$;
create function public.overseer__is_overseer() returns boolean language sql stable security definer set search_path = public as $$ select public.overseer_lock_applies() $$;
create function public.overseer__my_homes() returns setof uuid language sql stable security definer set search_path = public as $$
  select facility_id from public.overseer_home where user_id = auth.uid() $$;
create function public.overseer_can_access_resident(p_resident text) returns boolean language sql stable security definer set search_path = public as $$
  select public.overseer__is_overseer() and exists (
    select 1 from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active'
      join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
     where r.id::text = p_resident and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false
       and rm.facility_id in (select public.overseer__my_homes())) $$;

-- the two internal helpers, bodies as on live; EXECUTE revoked from every client role (what #1467 did)
create function public.note_type_allowed(p_role text, p_note_type text)
returns boolean language sql immutable set search_path = public as $function$
  select coalesce(
    case
      when public.normalize_role(p_role) in ('caregiver', 'home_overseer') then p_note_type = 'care'
      when public.normalize_role(p_role) in ('placement_agent', 'accounting_manager', 'home_admin', 'home_director', 'office_manager',
                                             'executive_director', 'app_manager', 'resident_services_coordinator', 'compliance_manager')
        then p_note_type in ('care', 'billing_general', 'billing_collections', 'administrative', 'internal')
      else false
    end, false);
$function$;
create function public.note_actor_role()
returns text language sql stable security definer set search_path = public as $function$
  select public.normalize_role(fa.assigned_role)
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.id = auth.uid()
   order by fa.assigned_role
   limit 1;
$function$;
revoke all on function public.note_type_allowed(text, text) from public, anon, authenticated;
revoke all on function public.note_actor_role() from public, anon, authenticated;
revoke all on function public.overseer_lock_applies() from public, anon;  grant execute on function public.overseer_lock_applies() to authenticated;
revoke all on function public.overseer_can_access_resident(text) from public, anon;  grant execute on function public.overseer_can_access_resident(text) to authenticated;
revoke all on function public.overseer__is_overseer() from public, anon, authenticated;
revoke all on function public.overseer__my_homes() from public, anon, authenticated;

create table resident_note (id uuid primary key default gen_random_uuid(), resident_id uuid references resident(id) on delete cascade, llc_id text,
  note_type text not null, body text, author_user_id uuid references user_profile(id), author_role text, pinned boolean default false,
  attachments jsonb default '[]'::jsonb, thread jsonb default '[]'::jsonb, deleted_at timestamptz, created_at timestamptz default now(), updated_at timestamptz default now(),
  edited_at timestamptz, edited_by_user_id uuid references user_profile(id), edit_history jsonb not null default '[]'::jsonb, source_task_id uuid);
create table note_follow_up (id uuid primary key default gen_random_uuid(), note_id uuid references resident_note(id) on delete cascade,
  resident_id uuid references resident(id) on delete cascade, llc_id text, assigned_to_user_id uuid references user_profile(id), assigned_by_user_id uuid references user_profile(id),
  due_date date, status text default 'open', snooze_count int default 0, snooze_history jsonb default '[]'::jsonb, deleted_at timestamptz,
  created_at timestamptz default now(), updated_at timestamptz default now(), manager_approval_granted boolean default false, escalation_notified boolean default false,
  approval_requested boolean default false, completed_at timestamptz, completed_by uuid, cancelled_reason text, assigned_to_role text,
  constraint note_follow_up_single_assignee check (not (assigned_to_user_id is not null and assigned_to_role is not null)));
create table care_note (id uuid primary key default gen_random_uuid(), resident_id uuid references resident(id) on delete cascade, note_type text, note_text text,
  created_by text, created_at timestamptz default now(), updated_at timestamptz default now());

-- grants as on live: authenticated SELECT / INSERT / DELETE on the three notes tables (UPDATE revoked by #1467); everything else open to authenticated
grant all on user_profile, functional_assignment, resident, room, bed, assignment, overseer_home, task, task_comment to authenticated, service_role;
grant select, insert, delete on resident_note, note_follow_up, care_note to authenticated;
grant all on resident_note, note_follow_up, care_note to service_role;

alter table user_profile enable row level security;
create policy authenticated_all on user_profile for all to authenticated using (true) with check (true);
alter table resident_note enable row level security; alter table note_follow_up enable row level security; alter table care_note enable row level security;
create policy resident_note_select_authenticated on resident_note for select to authenticated using (true);
create policy resident_note_insert_authenticated on resident_note for insert to authenticated with check (true);
create policy note_follow_up_select_authenticated on note_follow_up for select to authenticated using (true);
create policy note_follow_up_insert_authenticated on note_follow_up for insert to authenticated with check (true);
create policy care_note_select_authenticated on care_note for select to authenticated using (true);
create policy care_note_insert_authenticated on care_note for insert to authenticated with check (true);
create policy resident_note_overseer_care_only on resident_note as restrictive for all to authenticated
  using ((not (select overseer_lock_applies())) or (note_type = 'care')) with check ((not (select overseer_lock_applies())) or (note_type = 'care'));
create policy resident_note_overseer_home_lock on resident_note as restrictive for all to authenticated
  using ((not (select overseer_lock_applies())) or overseer_can_access_resident(resident_id::text))
  with check ((not (select overseer_lock_applies())) or overseer_can_access_resident(resident_id::text));

-- ── writer 1 (real body): the duplicate-override note, an AFTER INSERT trigger on resident running as the owner ──
create function public.dup_override_note_text(m jsonb, r text, b uuid, a timestamptz) returns text language sql immutable as $$ select 'dup override: ' || coalesce(r, '') $$;
create function public.note_duplicate_override_resident() returns trigger language plpgsql security definer set search_path = public as $function$
begin
  insert into resident_note (resident_id, llc_id, note_type, body, author_user_id, pinned)
  values (NEW.id, NEW.llc_id, 'administrative',
          public.dup_override_note_text(NEW.duplicate_override_matches, NEW.duplicate_override_reason,
                                        NEW.duplicate_override_by, NEW.duplicate_override_at),
          (select up.id from user_profile up where up.id = NEW.duplicate_override_by),
          false);
  return NEW;
end;
$function$;
create trigger trg_resident_duplicate_override_note after insert on resident for each row
  when (new.duplicate_override_reason is not null and new.duplicate_override_matches is not null) execute function public.note_duplicate_override_resident();
revoke all on function public.note_duplicate_override_resident() from public, anon;

-- ── writer 2 (stand-in, same INSERT as resident_note_sync_approval_task): the REQUESTER is the author, with source_task_id and a thread ──
create function public.zz_sync_approval_note(p_task uuid) returns uuid language plpgsql security definer set search_path = public as $function$
declare t task; v_gen jsonb; v_id uuid;
begin
  select * into t from task where id = p_task;
  select coalesce(jsonb_agg(jsonb_build_object('kind','comment','body',c.body,'author_user_id',c.author_id,'source_ref','task_comment:'||c.id)), '[]'::jsonb) into v_gen from task_comment c where c.task_id = t.id;
  insert into resident_note (resident_id, llc_id, note_type, body, author_user_id, author_role, pinned, attachments, thread, source_task_id, created_at, updated_at)
  values (t.resident_id, null, 'billing_general', 'approval summary', coalesce(t.assigned_by, t.assigned_to), 'placement_agent', false, '[]'::jsonb, v_gen, t.id, now(), now())
  returning id into v_id;
  return v_id;
end $function$;
create function public.zz_task_sync_trg() returns trigger language plpgsql security definer set search_path = public as $function$
begin perform public.zz_sync_approval_note(new.id); return new; end $function$;
create trigger zz_task_sync after update of resident_id on task for each row when (old.resident_id is null and new.resident_id is not null) execute function public.zz_task_sync_trg();

-- ── stand-ins for the other ways a system writes a note (INVOKER function, SQL function, DEFINER function) ──
create function public.zz_ins_invoker(p_res uuid, p_by uuid) returns void language plpgsql as $f$
begin insert into resident_note (resident_id, note_type, body, author_user_id, author_role, thread, created_at) values (p_res, 'billing_general', 'via invoker fn', p_by, 'forged_role', '[{"x":1}]', '2001-01-01'); end $f$;
create function public.zz_ins_sql(p_res uuid, p_by uuid) returns void language sql as $f$
  insert into resident_note (resident_id, note_type, body, author_user_id, author_role, thread, created_at) values (p_res, 'billing_general', 'via sql fn', p_by, 'forged_role', '[{"x":1}]', '2001-01-01') $f$;
create function public.zz_ins_definer(p_res uuid, p_by uuid) returns void language plpgsql security definer set search_path = public as $f$
begin insert into resident_note (resident_id, note_type, body, author_user_id, author_role, thread, created_at) values (p_res, 'billing_general', 'via definer fn', p_by, 'forged_role', '[{"x":1}]', '2001-01-01'); end $f$;
grant execute on function public.zz_ins_invoker(uuid, uuid), public.zz_ins_sql(uuid, uuid), public.zz_ins_definer(uuid, uuid) to authenticated;

-- ── people (labelled by role only in the proof output) ──
insert into user_profile (id, email, role, is_active) values
  ('00000000-0000-0000-0000-00000000a001', 'ed@test',  'admin', true),  ('00000000-0000-0000-0000-00000000a002', 'pa@test',  'user', true),
  ('00000000-0000-0000-0000-00000000a003', 'cg@test',  'user', true),   ('00000000-0000-0000-0000-00000000a004', 'ov@test',  'user', true),
  ('00000000-0000-0000-0000-00000000a005', 'it@test',  'user', true),   ('00000000-0000-0000-0000-00000000a006', 'acct@test','user', true),
  ('00000000-0000-0000-0000-00000000a007', 'rl@test',  'staff', true),  ('00000000-0000-0000-0000-00000000a008', 'oth@test', 'user', true),
  ('00000000-0000-0000-0000-00000000a009', 'ina@test', 'user', false);
insert into functional_assignment (user_email, assigned_role) values
  ('ed@test','executive_director'), ('pa@test','placement_agent'), ('cg@test','caregiver'), ('ov@test','home_overseer'), ('it@test','it_department'),
  ('acct@test','accounting_manager'), ('oth@test','placement_agent'), ('ina@test','placement_agent');   -- rl@test has NO functional role on purpose
-- one covered and one uncovered resident for the overseer
insert into room (id, facility_id) values ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000a2');
insert into bed (id, room_id) values ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000f1'), ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000f2');
insert into resident (id, first_name, last_name, llc_id) values ('00000000-0000-0000-0000-0000000000c1', 'Covered', 'Res', 'LLC-0001'), ('00000000-0000-0000-0000-0000000000c2', 'Uncovered', 'Res', 'LLC-0002');
insert into assignment (resident_id, bed_id) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1'), ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000e2');
insert into overseer_home values ('00000000-0000-0000-0000-00000000a004', '00000000-0000-0000-0000-0000000000a1');
