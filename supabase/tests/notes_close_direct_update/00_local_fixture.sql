-- Throwaway fixture for 20261212060500_notes_close_direct_update.sql (local cluster only; the LIVE proof is 01_live_dry_run.sql.in).
-- Reproduces the live state BEFORE the migration (read from live 2026-12-12): the three tables with their columns, FKs, CHECK and RLS
-- (select / insert / update policies true for authenticated, the two restrictive overseer policies on resident_note), Supabase's default
-- privileges, and the seven INVOKER note_* functions with PUBLIC / anon EXECUTE, copied from pg_get_functiondef.
-- The overseer helpers are STUBS with the same behaviour as live (flag = a home_overseer functional_assignment row; covers = a home she is on).
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;

create table user_profile (id uuid primary key, email text, first_name text, last_name text, role text, is_active boolean default true);
create table functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles jsonb default '[]'::jsonb);
create table resident (id uuid primary key default gen_random_uuid(), first_name text, last_name text, date_of_birth date, resident_match_key text,
  status text default 'active', is_soft_deleted boolean default false);
create table room (id uuid primary key default gen_random_uuid(), facility_id uuid);
create table bed (id uuid primary key default gen_random_uuid(), room_id uuid references room(id));
create table assignment (id uuid primary key default gen_random_uuid(), resident_id uuid references resident(id) on delete cascade, bed_id uuid references bed(id), status text default 'active');
create table overseer_home (user_id uuid, facility_id uuid);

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

alter table resident_note enable row level security; alter table note_follow_up enable row level security; alter table care_note enable row level security;
create policy resident_note_select_authenticated on resident_note for select to authenticated using (true);
create policy resident_note_insert_authenticated on resident_note for insert to authenticated with check (true);
create policy resident_note_update_authenticated on resident_note for update to authenticated using (true) with check (true);
create policy note_follow_up_select_authenticated on note_follow_up for select to authenticated using (true);
create policy note_follow_up_insert_authenticated on note_follow_up for insert to authenticated with check (true);
create policy note_follow_up_update_authenticated on note_follow_up for update to authenticated using (true) with check (true);
create policy care_note_select_authenticated on care_note for select to authenticated using (true);
create policy care_note_insert_authenticated on care_note for insert to authenticated with check (true);
create policy care_note_update_authenticated on care_note for update to authenticated using (true) with check (true);
create policy resident_note_overseer_care_only on resident_note as restrictive for all to authenticated
  using ((not (select overseer_lock_applies())) or (note_type = 'care')) with check ((not (select overseer_lock_applies())) or (note_type = 'care'));
create policy resident_note_overseer_home_lock on resident_note as restrictive for all to authenticated
  using ((not (select overseer_lock_applies())) or overseer_can_access_resident(resident_id::text))
  with check ((not (select overseer_lock_applies())) or overseer_can_access_resident(resident_id::text));

-- live bodies, copied from pg_get_functiondef (all SECURITY INVOKER, PUBLIC EXECUTE via the default privileges above)
create function public.note_edit(p_note_id uuid, p_body text) returns jsonb language plpgsql as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false;
begin
  select * into n from resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if n.deleted_at is not null then return jsonb_build_object('error','note_deleted'); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid and now() - n.created_at <= interval '24 hours' then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  if p_body is null or length(btrim(p_body)) = 0 then return jsonb_build_object('error','empty_body'); end if;
  if p_body = n.body then return jsonb_build_object('success', true, 'unchanged', true); end if;
  update resident_note set edit_history = coalesce(edit_history,'[]'::jsonb) || jsonb_build_object('edited_by_user_id', v_uid, 'edited_by_role', v_role, 'edited_at', now(), 'previous_body', n.body),
    body = p_body, edited_at = now(), edited_by_user_id = v_uid, updated_at = now() where id = p_note_id;
  return jsonb_build_object('success', true);
end; $function$;
create function public.note_soft_delete(p_note_id uuid) returns jsonb language plpgsql as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false;
begin
  select * into n from resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid and now() - n.created_at <= interval '1 hour' then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  update resident_note set deleted_at = now(), updated_at = now() where id = p_note_id;
  update note_follow_up set status = 'cancelled', cancelled_reason = 'note_deleted', updated_at = now() where note_id = p_note_id and status = 'open';
  return jsonb_build_object('success', true);
end; $function$;
create function public.note_restore(p_note_id uuid) returns jsonb language plpgsql as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false;
begin
  select * into n from resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if n.deleted_at is null then return jsonb_build_object('success', true, 'already_active', true); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  update resident_note set deleted_at = null, updated_at = now() where id = p_note_id;
  update note_follow_up set status = 'open', cancelled_reason = null, updated_at = now() where note_id = p_note_id and status = 'cancelled' and cancelled_reason = 'note_deleted';
  return jsonb_build_object('success', true);
end; $function$;
create function public.note_complete_follow_up(p_follow_up_id uuid, p_completion_reply text default null) returns jsonb language plpgsql as $function$
declare v_note_id uuid; v_uid uuid := auth.uid(); v_role text;
begin
  select role into v_role from user_profile where id = v_uid;
  update note_follow_up set status = 'completed', completed_at = now(), completed_by = v_uid, updated_at = now() where id = p_follow_up_id returning note_id into v_note_id;
  if v_note_id is null then return jsonb_build_object('error','follow_up_not_found'); end if;
  update resident_note set thread = coalesce(thread,'[]'::jsonb) || jsonb_build_object('author_user_id', v_uid, 'author_role', v_role, 'created_at', now(), 'kind', 'completion', 'body', coalesce(p_completion_reply,'')), updated_at = now() where id = v_note_id;
  return jsonb_build_object('success', true);
end; $function$;
create function public.note_snooze_follow_up(p_follow_up_id uuid, p_new_due_date date, p_reason_code text, p_reason_text text default null) returns jsonb language plpgsql as $function$
declare r note_follow_up%rowtype; v_notified boolean := false; v_prev date;
begin
  select * into r from note_follow_up where id = p_follow_up_id;
  if r.id is null then return jsonb_build_object('error','follow_up_not_found'); end if;
  if r.snooze_count >= 5 then return jsonb_build_object('error','max_snoozes'); end if;
  if r.snooze_count = 4 and coalesce(r.manager_approval_granted,false) = false then return jsonb_build_object('error','manager_approval_required'); end if;
  v_prev := r.due_date; if r.snooze_count = 3 then v_notified := true; end if;
  update note_follow_up set due_date = p_new_due_date, snooze_count = r.snooze_count + 1,
    escalation_notified = case when r.snooze_count = 3 then true else escalation_notified end,
    manager_approval_granted = case when r.snooze_count = 4 then false else manager_approval_granted end,
    snooze_history = coalesce(snooze_history,'[]'::jsonb) || jsonb_build_object('event_type','snoozed','previous_due_date', v_prev, 'new_due_date', p_new_due_date, 'reason_code', p_reason_code, 'reason_text', p_reason_text, 'snoozed_at', now()),
    updated_at = now() where id = p_follow_up_id;
  return jsonb_build_object('success', true, 'notified_author', v_notified);
end; $function$;
create function public.note_request_snooze_approval(p_follow_up_id uuid) returns jsonb language plpgsql as $function$
begin
  update note_follow_up set approval_requested = true, updated_at = now() where id = p_follow_up_id;
  if not found then return jsonb_build_object('error','follow_up_not_found'); end if;
  return jsonb_build_object('success', true, 'requested', true);
end; $function$;
create function public.note_reassign_follow_up(p_follow_up_id uuid, p_new_assignee_user_id uuid) returns jsonb language plpgsql as $function$
begin
  update note_follow_up set assigned_to_user_id = p_new_assignee_user_id,
    snooze_history = coalesce(snooze_history,'[]'::jsonb) || jsonb_build_object('event_type','reassigned','new_assignee_user_id', p_new_assignee_user_id, 'snoozed_at', now()), updated_at = now()
    where id = p_follow_up_id;
  if not found then return jsonb_build_object('error','follow_up_not_found'); end if;
  return jsonb_build_object('success', true);
end; $function$;

-- People (labelled by role only in the proof output)
insert into user_profile (id, email, role) values
  ('00000000-0000-0000-0000-00000000a001', 'am@test', 'admin'),   ('00000000-0000-0000-0000-00000000a002', 'ed@test', 'admin'),
  ('00000000-0000-0000-0000-00000000a003', 'acct@test', 'user'),  ('00000000-0000-0000-0000-00000000a004', 'tl1@test', 'user'),
  ('00000000-0000-0000-0000-00000000a005', 'tl2@test', 'user'),   ('00000000-0000-0000-0000-00000000a006', 'hd@test', 'user'),
  ('00000000-0000-0000-0000-00000000a007', 'pa1@test', 'user'),   ('00000000-0000-0000-0000-00000000a008', 'pa2@test', 'user'),
  ('00000000-0000-0000-0000-00000000a009', 'ov@test', 'user'),
  ('00000000-0000-0000-0000-00000000b001', 'x1@test', 'user'),    ('00000000-0000-0000-0000-00000000b002', 'x2@test', 'user');
insert into functional_assignment (user_email, assigned_role) values
  ('am@test','app_manager'), ('ed@test','executive_director'), ('acct@test','accounting_manager'), ('tl1@test','compliance_manager'), ('tl2@test','compliance_manager'),
  ('hd@test','home_director'), ('pa1@test','placement_agent'), ('pa2@test','placement_agent'), ('ov@test','home_overseer');
-- one covered and one uncovered resident for the overseer
insert into room (id, facility_id) values ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000a2');
insert into bed (id, room_id) values ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000f1'), ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000f2');
insert into resident (id, first_name, last_name) values ('00000000-0000-0000-0000-0000000000c1', 'Covered', 'Res'), ('00000000-0000-0000-0000-0000000000c2', 'Uncovered', 'Res');
insert into assignment (resident_id, bed_id) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1'), ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000e2');
insert into overseer_home values ('00000000-0000-0000-0000-00000000a009', '00000000-0000-0000-0000-0000000000a1');
