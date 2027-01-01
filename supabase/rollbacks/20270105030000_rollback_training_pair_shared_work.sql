-- Rollback of 20270105030000_training_pair_shared_work.sql. Forms already taken over stay with whoever holds them; the handoff record is kept.
set local lock_timeout = '3s';
update public.user_coverage u set starts_on = least(u.starts_on, public.overseer__today() - 1), ends_on = public.overseer__today() - 1
  from public.overseer_cover c where c.shared_work and u.id = c.reverse_user_coverage_id;
drop trigger if exists trg_walkthrough_no_duplicate_after_handoff on public.walkthrough;
drop trigger if exists trg_mar_check_no_duplicate_after_handoff on public.mar_check;

create or replace function public.task_walkthrough_item_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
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
  -- Cancel is leadership's call (owner decision 2026-12-12): not the assignee, not the creator, not anyone writing the row directly.
  -- Leadership cancels through public.walkthrough_task_cancel(), which runs as the owner and so never reaches this refusal.
  if new.status is distinct from old.status and new.status = 'cancelled' then
    raise exception 'Only leadership can cancel a walkthrough task. Ask a Team Lead, Home Director or executive.' using errcode = '42501';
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

create or replace function public.task_mar_check_item_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    if new.task_type is distinct from 'mar_check_item' then return new; end if;
  elsif tg_op = 'DELETE' then
    if old.task_type is distinct from 'mar_check_item' then return old; end if;
  else
    if old.task_type is distinct from 'mar_check_item' and new.task_type is distinct from 'mar_check_item' then return new; end if;
  end if;
  -- mar_check_submit runs as the owner; so do the scheduled jobs and the service role
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'MAR check tasks are created and removed by the MAR check only.' using errcode = '42501';
  end if;
  if new.task_type is distinct from old.task_type or new.facility_id is distinct from old.facility_id
     or new.due_date is distinct from old.due_date or new.assigned_to is distinct from old.assigned_to
     or new.reviewer_id is distinct from old.reviewer_id or new.title is distinct from old.title
     or new.source_entity_id is distinct from old.source_entity_id or new.priority is distinct from old.priority then
    raise exception 'The owner, due date and details of a MAR check task cannot be changed here.' using errcode = '42501';
  end if;
  if auth.uid() is distinct from old.assigned_to then
    raise exception 'You can see this task but not change it.' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.task_due_date_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_signed boolean := current_user in ('authenticated', 'anon');
  v_rpc    boolean := coalesce(current_setting('app.task_extension_rpc', true), '') = 'on' and current_user not in ('authenticated', 'anon');
  v_uid    uuid    := auth.uid();
begin
  if not v_rpc then
    -- The record of the original date is the system's. A signed-in caller never writes it.
    if v_signed and new.original_due_date is distinct from old.original_due_date then
      raise exception 'The original due date is recorded by the system and cannot be edited.'
        using errcode = '42501';
    end if;

    -- Walkthrough, MAR-check and recurring tasks already have their own due-date guards (and their own error text). Leave them exactly
    -- as they are: no second answer from this trigger, no stamp. (Those due dates stay locked exactly as today.)
    if coalesce(old.task_type, 'task') in ('walkthrough_item', 'mar_check_item', 'recurring_task')
       or coalesce(new.task_type, 'task') in ('walkthrough_item', 'mar_check_item', 'recurring_task') then
      return new;
    end if;

    -- The past-due time report list is generated daily; its due date is set by the generator only.
    if v_signed
       and new.due_date is distinct from old.due_date
       and (old.task_type = 'past_due_timesheets' or new.task_type = 'past_due_timesheets') then
      raise exception 'The due date of a past-due time report task is set by the system.'
        using errcode = '42501';
    end if;

    -- An Administrator Overseer cannot move the due date of a task assigned to her. She asks for more time instead.
    if new.due_date is distinct from old.due_date
       and v_uid is not null
       and old.assigned_to = v_uid
       and (select public.overseer_lock_applies()) then
      raise exception 'You cannot change the due date of your own task. Use "Ask for more time" on the task.'
        using errcode = '42501';
    end if;

    -- ... and she cannot hand her own task to someone else: that would let her edit the date while it is theirs (when she is also the
    -- task's assigner she can still see and update it) and then take it back. A reassignment goes through Operations.
    if new.assigned_to is distinct from old.assigned_to
       and v_signed
       and v_uid is not null
       and old.assigned_to = v_uid
       and (select public.overseer_lock_applies()) then
      raise exception 'You cannot hand your own task to someone else here. Ask Operations to reassign it.'
        using errcode = '42501';
    end if;
  end if;

  -- Stamp the original date on the FIRST change (any route that got this far: an extension, or an executive's edit of an overseer's
  -- task). One place, so there is one definition of "original". This is a RECORD of the first original date (days_late reads it); it
  -- does not count extensions, so whoever moved the date, her free extension is unaffected (see task_extension_free_available).
  if new.due_date is distinct from old.due_date
     and new.original_due_date is null
     and old.original_due_date is null
     and (v_rpc or public.task_assignee_is_overseer(old.assigned_to)) then
    new.original_due_date := old.due_date;
  end if;

  return new;
end;
$$;

create or replace function public.maintenance_proof__can_read(p_task_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.maintenance_proof__on() and auth.uid() is not null and public.maintenance_proof__is_repair(p_task_id)
     and exists (select 1 from public.task t where t.id = p_task_id
                   and (t.assigned_to = auth.uid() or (t.status = 'submitted' and public.maintenance_proof__is_team_lead())))
$$;
revoke all on function public.maintenance_proof__can_read(uuid) from public, anon, authenticated;
grant execute on function public.maintenance_proof__can_read(uuid) to service_role;

create or replace function public.maintenance_proof__can_upload(p_task_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.maintenance_proof__on() and auth.uid() is not null
     and exists (select 1 from public.task t where t.id = p_task_id and t.assigned_to = auth.uid() and t.status in ('pending', 'rework'))
     and public.maintenance_proof__is_repair(p_task_id)
$$;
revoke all on function public.maintenance_proof__can_upload(uuid) from public, anon, authenticated;
grant execute on function public.maintenance_proof__can_upload(uuid) to service_role;

create or replace function public.maintenance_proof_add(p_task_id uuid, p_path text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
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
revoke all on function public.maintenance_proof_add(uuid, text) from public, anon;
grant execute on function public.maintenance_proof_add(uuid, text) to authenticated, service_role;

create or replace function public.maintenance_proof_status(p_task_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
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
revoke all on function public.maintenance_proof_status(uuid) from public, anon;
grant execute on function public.maintenance_proof_status(uuid) to authenticated, service_role;

create or replace function public.maintenance_proof_submit(p_task_id uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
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
     'Repair proof waiting for approval at home #' || coalesce(v_home, '?'), 'Tap to open the repair review and look at the photos.',
     public.repair_review_url(t.facility_id, p_task_id), 'task', p_task_id::text, 'maintenance_proof_submit', 'none', false)
  on conflict do nothing;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.maintenance_proof_submit(uuid, text) from public, anon;
grant execute on function public.maintenance_proof_submit(uuid, text) to authenticated, service_role;

create or replace function public.overseer_cover_end(p_cover_id uuid, p_dry_run boolean default true) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_today date := public.overseer__today();
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  c public.overseer_cover;
begin
  if auth.uid() is null or not public.is_exec() then
    raise exception 'Only an executive can end overseer cover.' using errcode = '42501';
  end if;
  select * into c from public.overseer_cover where id = p_cover_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'No such cover window.'); end if;
  if c.cancelled_at is not null then return jsonb_build_object('ok', false, 'error', 'This cover window was already ended.'); end if;
  if c.ends_on < v_today then return jsonb_build_object('ok', false, 'error', 'This cover window has already run out.'); end if;
  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'id', c.id, 'note', 'The window and its task coverage would end now. Nothing was written.');
  end if;
  update public.overseer_cover set cancelled_at = now(), cancelled_by = v_actor where id = c.id;
  if c.user_coverage_id is not null then
    update public.user_coverage set starts_on = least(starts_on, v_today - 1), ends_on = v_today - 1
     where id = c.user_coverage_id and covered_user_id = c.covered_user_id and covering_user_id = c.covering_user_id;
  end if;
  return jsonb_build_object('ok', true, 'dry_run', false, 'id', c.id);
end $$;
revoke all on function public.overseer_cover_end(uuid, boolean) from public, anon;
grant execute on function public.overseer_cover_end(uuid, boolean) to authenticated, service_role;

create or replace function public.walkthrough_training_view(p_owner uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.walkthrough_training_can_view(p_owner) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'as_of', now(), 'walkthroughs', coalesce((
    select jsonb_agg(jsonb_build_object(
      'walkthrough', public.overseer__wt_json(w),
      'answers', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'code', i.code, 'label', i.label, 'status', a.status,
          'note', a.note, 'urgent', a.urgent, 'photo_paths', a.photo_paths, 'resident_label', a.resident_label) order by i.sort, i.code)
        from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id where a.walkthrough_id = w.id), '[]'::jsonb))
      order by w.walkthrough_date desc)
    from public.walkthrough w
    where w.overseer_id = p_owner and not w.is_practice and w.status <> 'cancelled'
      and w.week_start = public.overseer__week_start(public.overseer__today())), '[]'::jsonb));
end $$;
revoke all on function public.walkthrough_training_view(uuid) from public, anon;
grant execute on function public.walkthrough_training_view(uuid) to authenticated, service_role;

create or replace function public.walkthrough_training_can_read_photo(p_name text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  begin v_id := (storage.foldername(p_name))[1]::uuid; exception when others then return false; end;
  return exists (select 1 from public.walkthrough w
    where w.id = v_id and not w.is_practice and w.status <> 'cancelled'
      and w.week_start = public.overseer__week_start(public.overseer__today())
      and public.walkthrough_training_can_view(w.overseer_id));
end $$;
revoke all on function public.walkthrough_training_can_read_photo(text) from public, anon;
grant execute on function public.walkthrough_training_can_read_photo(text) to authenticated, service_role;

drop function if exists public.overseer_form_no_duplicate();
drop function if exists public.overseer_form_take_over(text, uuid);
drop function if exists public.overseer_form_last_handoff(uuid);
drop function if exists public.overseer_pair_forms();
drop function if exists public.overseer_cover_set_shared(uuid, boolean, boolean);
drop function if exists public.overseer_pair_ok(uuid, uuid);
drop function if exists public.overseer_pair_partner(uuid);
alter table public.overseer_cover drop constraint if exists overseer_cover_shared_is_training;
alter table public.overseer_cover drop column if exists shared_work, drop column if exists reverse_user_coverage_id;
