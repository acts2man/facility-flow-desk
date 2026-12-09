-- Maintenance proof photos and approval ("doer uploads proof -> submitted -> a team lead approves or sends back").
--
-- Owner decisions (Troy, 2026-12-09):
--   * An Administrator Overseer can upload proof photos on a maintenance repair she is assigned (her own "I'll handle it" repairs), and the
--     Maintenance Primary / a Maintenance member uploads his own photos on repairs forwarded to him.
--   * The doer uploads proof, the task moves to 'submitted' (an EXISTING task status: task_status_check already allows it, so no constraint
--     changes), then a team lead reviews the photos and approves or sends it back with a note. Send-back returns the task to the doer
--     (status 'rework').
--   * Approver = a login whose PRIMARY functional role is compliance_manager (Team Lead). The Primary may approve a repair assigned to
--     himself, for now. Team lead is NOT added to is_exec_or_home_director(); their extra photo read is limited to tasks awaiting approval.
--   * The overseer file lock stays for everything else. She may add and read ONLY proof photos of repairs assigned to her.
--
-- Scope: walkthrough repair tasks (task_type 'walkthrough_item' whose answer's item category is 'maintenance'), both routes (self / refer).
-- NOT covered: hand-made 'maintenance_request' tasks (no walkthrough answer behind them).
--
-- Storage design: the PRIVATE bucket walkthrough-photos (signed links only), path <task_id>/<uuid>.<ext>, the existing 1 MB / image-only limits.
-- care-home-files is a public bucket and is locked for overseers, so it is not used. No bucket, no storage policy is created or changed;
-- only the two existing path-rule functions gain one more OR branch each, and that branch is false while the switch is off.
--
-- SWITCH: overseer_portal_settings 'maintenance_proof_enabled', seeded 'false' (on conflict do nothing). Every new function refuses and
-- every new branch is false while it is false. Troy turns it on himself:
--   update public.overseer_portal_settings set value = 'true', updated_at = now() where key = 'maintenance_proof_enabled';
--
-- What the switch changes when ON (and only then): a direct write of status 'approved' / 'submitted' on a repair task by its assignee is
-- refused by the task guard (so proof + review cannot be skipped), and maintenance_close refuses (use proof + submit). Everything else in
-- the guard is the live text. Who may change a walkthrough task at all is unchanged: only the assignee, and these functions run as owner.
--
-- Reminders / lateness (read from the repo): task-reminder-sweep and the repair escalation sweep act only on status pending / rework, so a
-- submitted repair stops reminding the doer. v_task_metrics.days_late stops counting once closed_at is set; a submitted task keeps its
-- days_late until approved (first_submitted_at is stamped, as the generic submit does). maintenance_repair_list already counts 'submitted'
-- as open. task_sync_completed_flag Rule 1 only collapses submitted -> approved when reviewer_id = assigned_to; reviewer_id is left NULL.
--
-- Money / billing objects: not touched. Rollback: supabase/rollbacks/20261209161500_rollback_maintenance_proof_photos.sql

insert into public.overseer_portal_settings (key, value) values ('maintenance_proof_enabled', 'false')
on conflict (key) do nothing;

-- ── tables: row security on, nothing for anon / PUBLIC / signed-in logins ───────────────────────────
create table if not exists public.maintenance_proof_photo (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.task(id) on delete cascade,
  path text not null unique,
  uploaded_by uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists maintenance_proof_photo_task on public.maintenance_proof_photo (task_id);

create table if not exists public.maintenance_proof_review (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.task(id) on delete cascade,
  decision text not null check (decision in ('approved', 'sent_back')),
  reviewer_id uuid not null,            -- the REAL login (auth.uid()), not the mapped actor
  note text,
  created_at timestamptz not null default now(),
  constraint maintenance_proof_review_note_len check (char_length(coalesce(note, '')) <= 1000)
);
create index if not exists maintenance_proof_review_task on public.maintenance_proof_review (task_id);

alter table public.maintenance_proof_photo enable row level security;
revoke all on public.maintenance_proof_photo from public, anon, authenticated;
alter table public.maintenance_proof_review enable row level security;
revoke all on public.maintenance_proof_review from public, anon, authenticated;

-- ── internal helpers (no client grant) ──────────────────────────────────────────────────────────────
create or replace function public.maintenance_proof__on() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select value from public.overseer_portal_settings where key = 'maintenance_proof_enabled'), 'false') = 'true'
$$;

create or replace function public.maintenance_proof__is_repair(p_task_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.task t
                   join public.walkthrough_answer a on a.task_id = t.id
                   join public.walkthrough_item i on i.id = a.item_id
                  where t.id = p_task_id and t.task_type = 'walkthrough_item' and i.category = 'maintenance')
$$;

-- Team Lead = PRIMARY functional role compliance_manager (additional roles, tab grants and platform admin do not count).
create or replace function public.maintenance_proof__is_team_lead(p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select public.normalize_role(fa.assigned_role)
                     from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                    where up.id = p_uid and coalesce(up.is_active, false) order by fa.created_at limit 1) = 'compliance_manager', false)
$$;

create or replace function public.maintenance_proof__is_primary(p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
                  where m.user_id = p_uid and m.is_primary and m.active and coalesce(up.is_active, false))
$$;

-- may this login ADD a proof photo (storage insert) to this task right now?
create or replace function public.maintenance_proof__can_upload(p_task_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.maintenance_proof__on() and auth.uid() is not null
     and exists (select 1 from public.task t where t.id = p_task_id and t.assigned_to = auth.uid() and t.status in ('pending', 'rework'))
     and public.maintenance_proof__is_repair(p_task_id)
$$;

-- may this login READ this task's proof photos? The doer; a team lead only while the task awaits approval.
create or replace function public.maintenance_proof__can_read(p_task_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.maintenance_proof__on() and auth.uid() is not null and public.maintenance_proof__is_repair(p_task_id)
     and exists (select 1 from public.task t where t.id = p_task_id
                   and (t.assigned_to = auth.uid() or (t.status = 'submitted' and public.maintenance_proof__is_team_lead())))
$$;

-- may this login approve / send back this task? (task must be submitted; checked by the caller)
create or replace function public.maintenance_proof__can_review(p_task_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.maintenance_proof__is_team_lead()
      or (exists (select 1 from public.task t where t.id = p_task_id and t.assigned_to = auth.uid())
          and public.maintenance_proof__is_primary())
$$;

revoke all on function public.maintenance_proof__on() from public, anon, authenticated;
revoke all on function public.maintenance_proof__is_repair(uuid) from public, anon, authenticated;
revoke all on function public.maintenance_proof__is_team_lead(uuid) from public, anon, authenticated;
revoke all on function public.maintenance_proof__is_primary(uuid) from public, anon, authenticated;
revoke all on function public.maintenance_proof__can_upload(uuid) from public, anon, authenticated;
revoke all on function public.maintenance_proof__can_read(uuid) from public, anon, authenticated;
revoke all on function public.maintenance_proof__can_review(uuid) from public, anon, authenticated;

-- The task guard runs as the signed-in user (not definer: its current_user test depends on that), so the ONE yes/no it asks must be
-- executable by signed-in logins. It returns a boolean about the row being edited and nothing else.
create or replace function public.maintenance_proof_blocks_direct_status(p_task_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.maintenance_proof__on() and public.maintenance_proof__is_repair(p_task_id)
$$;
revoke all on function public.maintenance_proof_blocks_direct_status(uuid) from public, anon;
grant execute on function public.maintenance_proof_blocks_direct_status(uuid) to authenticated, service_role;

-- ── storage path rules: live text + one OR branch each (false while the switch is off) ──────────────
create or replace function public.overseer_can_upload_photo(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  begin v_id := (storage.foldername(p_name))[1]::uuid; exception when others then return false; end;
  if p_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$' then return false; end if;
  return exists (select 1 from public.walkthrough w where w.id = v_id and w.overseer_id = auth.uid() and w.status = 'draft')
      or (public.overseer__is_member() and exists (select 1 from public.overseer_repair_state s where s.task_id = v_id))
      or public.maintenance_proof__can_upload(v_id);
end $$;

create or replace function public.overseer_can_read_photo(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  begin v_id := (storage.foldername(p_name))[1]::uuid; exception when others then return false; end;
  return exists (select 1 from public.walkthrough w where w.id = v_id and (
            w.overseer_id = auth.uid()
            or (not w.is_practice and public.overseer__is_leadership())
            or (not w.is_practice and public.overseer__is_member() and exists (
                  select 1 from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
                  where a.walkthrough_id = w.id and i.category = 'maintenance'))))
      or ((public.overseer__is_member() or public.overseer__is_leadership())
          and exists (select 1 from public.overseer_repair_state s where s.task_id = v_id))
      or public.maintenance_proof__can_read(v_id);
end $$;

-- ── task guard: live text + one block, only while the switch is on ───────────────────────────────────
create or replace function public.task_walkthrough_item_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.task_type is distinct from 'walkthrough_item' then return new; end if;
  elsif tg_op = 'DELETE' then
    if old.task_type is distinct from 'walkthrough_item' then return old; end if;
  else
    if old.task_type is distinct from 'walkthrough_item' and new.task_type is distinct from 'walkthrough_item' then return new; end if;
  end if;
  -- the walkthrough functions run as the owner; so do the scheduled jobs and service role
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'Walkthrough tasks are created and removed by the walkthrough only.' using errcode = '42501';
  end if;
  if new.task_type is distinct from old.task_type or new.facility_id is distinct from old.facility_id
     or new.due_date is distinct from old.due_date or new.assigned_to is distinct from old.assigned_to
     or new.reviewer_id is distinct from old.reviewer_id or new.title is distinct from old.title
     or new.source_entity_id is distinct from old.source_entity_id or new.priority is distinct from old.priority then
    raise exception 'The owner, due date and details of a walkthrough task cannot be changed here.' using errcode = '42501';
  end if;
  if auth.uid() is distinct from old.assigned_to then
    raise exception 'You can see this task but not change it.' using errcode = '42501';
  end if;
  -- proof flow: while the switch is on, a repair is finished only through proof photos + submit + review
  if new.status is distinct from old.status and new.status in ('approved', 'submitted')
     and public.maintenance_proof_blocks_direct_status(old.id) then
    raise exception 'Add proof photos and submit this repair for review. A team lead approves it.' using errcode = '42501';
  end if;
  return new;
end $$;

-- ── maintenance_close: live text + a refusal while the switch is on ──────────────────────────────────
create or replace function public.maintenance_close(p_task_id uuid, p_note text, p_photo_path text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.task; v_setting text;
begin
  if not public.overseer__is_member() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into t from public.task where id = p_task_id and task_type = 'walkthrough_item'
     and exists (select 1 from public.overseer_repair_state where task_id = p_task_id) for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That repair was not found.'); end if;
  if t.status not in ('pending', 'rework') then return jsonb_build_object('ok', false, 'error', 'That repair is already closed.'); end if;
  if public.maintenance_proof__on() and public.maintenance_proof__is_repair(p_task_id) then
    return jsonb_build_object('ok', false, 'error', 'Add proof photos and submit this repair for review. A team lead approves it.');
  end if;
  select photo_on_close into v_setting from public.task_type_setting where task_type = 'repair';
  if coalesce(v_setting, 'optional') = 'required' and p_photo_path is null then
    return jsonb_build_object('ok', false, 'error', 'A photo of the finished fix is required.');
  end if;
  if p_photo_path is not null and not public.overseer__photo_ok(p_photo_path, p_task_id) then
    return jsonb_build_object('ok', false, 'error', 'The photo is not valid.');
  end if;
  update public.task set status = 'approved', review_note = nullif(btrim(p_note), ''), reviewed_at = now(), updated_at = now() where id = p_task_id;
  update public.overseer_repair_state set closed_note = nullif(btrim(p_note), ''), closed_photo_path = p_photo_path where task_id = p_task_id;
  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (p_task_id, 'closed', t.status, 'approved', public.effective_actor_uuid(auth.uid()), 'Closed by a Maintenance member');
  return jsonb_build_object('ok', true);
end $$;

-- ── client functions ────────────────────────────────────────────────────────────────────────────────
create or replace function public.maintenance_proof_enabled() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ok', true, 'enabled', auth.uid() is not null and public.maintenance_proof__on())
$$;

-- one task's proof state for the screen. Refuses (42501) anyone who may not see this task's photos.
create or replace function public.maintenance_proof_status(p_task_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare t public.task; v_doer boolean; v_review boolean; v_read boolean;
begin
  if auth.uid() is null then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if not public.maintenance_proof__on() then return jsonb_build_object('ok', true, 'enabled', false); end if;
  select * into t from public.task where id = p_task_id;
  if not found or not public.maintenance_proof__is_repair(p_task_id) then return jsonb_build_object('ok', true, 'enabled', true, 'applies', false); end if;
  v_doer := t.assigned_to = auth.uid();
  v_review := t.status = 'submitted' and public.maintenance_proof__can_review(p_task_id);
  v_read := public.maintenance_proof__can_read(p_task_id);
  if not (v_doer or v_review or v_read) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  return jsonb_build_object('ok', true, 'enabled', true, 'applies', true, 'status', t.status,
    'can_upload', v_doer and t.status in ('pending', 'rework'),
    'can_submit', v_doer and t.status in ('pending', 'rework')
                  and exists (select 1 from public.maintenance_proof_photo p where p.task_id = p_task_id),
    'can_review', v_review, 'review_note', case when t.status = 'rework' then t.review_note else null end,
    'photos', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'path', p.path, 'created_at', p.created_at) order by p.created_at)
                          from public.maintenance_proof_photo p where p.task_id = p_task_id and v_read), '[]'::jsonb));
end $$;

-- register a photo the doer already uploaded to walkthrough-photos
create or replace function public.maintenance_proof_add(p_task_id uuid, p_path text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.task;
begin
  if auth.uid() is null then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if not public.maintenance_proof__on() then return jsonb_build_object('ok', false, 'error', 'Proof photos are not turned on yet.'); end if;
  select * into t from public.task where id = p_task_id and assigned_to = auth.uid() for update;
  if not found or not public.maintenance_proof__is_repair(p_task_id) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if t.status not in ('pending', 'rework') then return jsonb_build_object('ok', false, 'error', 'This repair is no longer open for photos.'); end if;
  if p_path is null or not public.overseer__photo_ok(p_path, p_task_id) then return jsonb_build_object('ok', false, 'error', 'The photo is not valid.'); end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'walkthrough-photos' and o.name = p_path and (o.owner = auth.uid() or o.owner_id = auth.uid()::text)) then
    return jsonb_build_object('ok', false, 'error', 'That photo was not uploaded.');
  end if;
  if (select count(*) from public.maintenance_proof_photo where task_id = p_task_id) >= 8 then
    return jsonb_build_object('ok', false, 'error', 'A repair can have up to 8 proof photos.');
  end if;
  insert into public.maintenance_proof_photo (task_id, path, uploaded_by) values (p_task_id, p_path, auth.uid()) on conflict (path) do nothing;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.maintenance_proof_submit(p_task_id uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.task; v_home text; v_title text;
begin
  if auth.uid() is null then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if not public.maintenance_proof__on() then return jsonb_build_object('ok', false, 'error', 'Proof photos are not turned on yet.'); end if;
  select * into t from public.task where id = p_task_id and assigned_to = auth.uid() for update;
  if not found or not public.maintenance_proof__is_repair(p_task_id) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if t.status not in ('pending', 'rework') then return jsonb_build_object('ok', false, 'error', 'This repair is not open.'); end if;
  if not exists (select 1 from public.maintenance_proof_photo where task_id = p_task_id) then
    return jsonb_build_object('ok', false, 'error', 'Add at least one proof photo first.');
  end if;
  update public.task set status = 'submitted', submitted_at = now(), first_submitted_at = coalesce(first_submitted_at, now()),
         last_activity_at = now(), updated_at = now() where id = p_task_id;
  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (p_task_id, 'submitted', t.status, 'submitted', public.effective_actor_uuid(auth.uid()), 'Proof photos submitted for review');
  if nullif(btrim(p_note), '') is not null then
    insert into public.task_comment (task_id, author_id, body, kind, created_at) values (p_task_id, auth.uid(), btrim(p_note), 'comment', clock_timestamp());
  end if;
  select f.home_number into v_home from public.facility f where f.id = t.facility_id;
  -- one heads-up for the team leads; no note or photo text (system_alert is readable by every signed-in login)
  insert into public.system_alert (alert_type, alert_domain, severity, assigned_role, notify_roles, facility_id, triggered_at, context_key,
     title, description, action_url, source_entity_type, source_entity_id, triggered_by_action, escalation_status, promotable)
  values ('maintenance_proof_submitted', 'walkthrough', 'info', 'compliance_manager', array['compliance_manager'], t.facility_id, now(),
     'maintenance_proof_submitted:' || p_task_id || ':' || (select count(*) from public.maintenance_proof_review where task_id = p_task_id),
     'Repair proof waiting for approval at home #' || coalesce(v_home, '?'), 'Open Care Homes, Today tab, Repairs, to review the photos.',
     '/tasks?task=' || p_task_id::text, 'task', p_task_id::text, 'maintenance_proof_submit', 'none', false)
  on conflict do nothing;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.maintenance_proof_review(p_task_id uuid, p_decision text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.task; v_note text := nullif(btrim(p_note), '');
begin
  if auth.uid() is null then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if not public.maintenance_proof__on() then return jsonb_build_object('ok', false, 'error', 'Proof photos are not turned on yet.'); end if;
  if p_decision not in ('approve', 'send_back') then return jsonb_build_object('ok', false, 'error', 'Choose approve or send back.'); end if;
  select * into t from public.task where id = p_task_id for update;
  if not found or not public.maintenance_proof__is_repair(p_task_id) then return jsonb_build_object('ok', false, 'error', 'That repair was not found.'); end if;
  if not public.maintenance_proof__can_review(p_task_id) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if t.status <> 'submitted' then return jsonb_build_object('ok', false, 'error', 'That repair is not waiting for approval.'); end if;
  if p_decision = 'send_back' and (v_note is null or char_length(v_note) < 3) then
    return jsonb_build_object('ok', false, 'error', 'Tell them what to fix (at least 3 characters).');
  end if;
  if p_decision = 'approve' then
    update public.task set status = 'approved', review_note = v_note, reviewed_at = now(), closed_at = now(), last_activity_at = now(), updated_at = now()
     where id = p_task_id;
    update public.overseer_repair_state set closed_note = coalesce(v_note, closed_note),
           closed_photo_path = (select p.path from public.maintenance_proof_photo p where p.task_id = p_task_id order by p.created_at desc limit 1)
     where task_id = p_task_id;
  else
    update public.task set status = 'rework', review_note = v_note, reviewed_at = now(), rework_count = coalesce(rework_count, 0) + 1,
           last_activity_at = now(), updated_at = now() where id = p_task_id;
    insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id, facility_id, triggered_at, context_key,
       title, description, action_url, source_entity_type, source_entity_id, triggered_by_action, escalation_status, promotable)
    values ('maintenance_proof_sent_back', 'walkthrough', 'warning', t.assigned_to::text, t.facility_id, now(),
       'maintenance_proof_sent_back:' || p_task_id || ':' || (select count(*) from public.maintenance_proof_review where task_id = p_task_id),
       'A repair was sent back: ' || t.title, 'Open the task to see what to fix, then add new photos and submit again.',
       '/tasks?task=' || p_task_id::text, 'task', p_task_id::text, 'maintenance_proof_review', 'none', false)
    on conflict do nothing;
  end if;
  insert into public.maintenance_proof_review (task_id, decision, reviewer_id, note)
  values (p_task_id, case when p_decision = 'approve' then 'approved' else 'sent_back' end, auth.uid(), v_note);
  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (p_task_id, case when p_decision = 'approve' then 'approved' else 'sent_back' end, 'submitted',
          case when p_decision = 'approve' then 'approved' else 'rework' end, public.effective_actor_uuid(auth.uid()),
          case when p_decision = 'approve' then 'Proof approved' else 'Sent back: ' || v_note end);
  return jsonb_build_object('ok', true, 'status', case when p_decision = 'approve' then 'approved' else 'rework' end);
end $$;

-- repairs waiting for the caller's approval (team lead: all; the Primary: only his own)
create or replace function public.maintenance_proof_review_queue() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if not public.maintenance_proof__on() then return jsonb_build_object('ok', true, 'enabled', false, 'repairs', '[]'::jsonb); end if;
  return jsonb_build_object('ok', true, 'enabled', true, 'repairs', coalesce((
    select jsonb_agg(jsonb_build_object('task_id', t.id, 'home_number', f.home_number, 'home_name', regexp_replace(f.name, '^#\d+\s*', ''),
      'item_label', i.label, 'note', a.note, 'urgent', a.urgent, 'submitted_at', t.submitted_at,
      'assigned_name', btrim(coalesce(au.first_name, '') || ' ' || coalesce(au.last_name, '')), 'photo_count',
      (select count(*) from public.maintenance_proof_photo p where p.task_id = t.id)) order by a.urgent desc, t.submitted_at)
    from public.task t
    join public.walkthrough_answer a on a.task_id = t.id
    join public.walkthrough_item i on i.id = a.item_id and i.category = 'maintenance'
    left join public.facility f on f.id = t.facility_id
    left join public.user_profile au on au.id = t.assigned_to
    where t.task_type = 'walkthrough_item' and t.status = 'submitted' and public.maintenance_proof__can_review(t.id)), '[]'::jsonb));
end $$;

do $g$
declare f text;
begin
  foreach f in array array['maintenance_proof_enabled()', 'maintenance_proof_status(uuid)', 'maintenance_proof_add(uuid,text)',
    'maintenance_proof_submit(uuid,text)', 'maintenance_proof_review(uuid,text,text)', 'maintenance_proof_review_queue()'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('revoke all on function public.%s from anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $g$;
-- Literal copies for the definer-grant guard.
revoke all on function public.maintenance_proof_enabled() from public, anon;
revoke all on function public.maintenance_proof_status(uuid) from public, anon;
revoke all on function public.maintenance_proof_add(uuid, text) from public, anon;
revoke all on function public.maintenance_proof_submit(uuid, text) from public, anon;
revoke all on function public.maintenance_proof_review(uuid, text, text) from public, anon;
revoke all on function public.maintenance_proof_review_queue() from public, anon;

-- Replaced functions keep their existing grants (CREATE OR REPLACE); restated here for the definer-grant guard. No privilege changes.
revoke all on function public.overseer_can_upload_photo(text) from public, anon;
grant execute on function public.overseer_can_upload_photo(text) to authenticated, service_role;
revoke all on function public.overseer_can_read_photo(text) from public, anon;
grant execute on function public.overseer_can_read_photo(text) to authenticated, service_role;
revoke all on function public.maintenance_close(uuid, text, text) from public, anon;
grant execute on function public.maintenance_close(uuid, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
