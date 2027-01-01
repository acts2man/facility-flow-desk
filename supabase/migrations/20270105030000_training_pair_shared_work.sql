-- Training pair "shared work" (owner request 2027-01-01): while the switch on a training window is on, the trainer and the trainee can both
-- work the trainer's own homes: each can finish the other's tasks there, watch the other's walkthrough, and take over a walkthrough, MAR check
-- or scorecard the other started. Every other cover window (vacation cover, and training windows without the switch) is unchanged.
--   WHO READS / WRITES: overseer_cover keeps its select policy; only overseer_cover_set_shared() (is_exec()) writes the two new columns.
--     overseer_form_handoff (who handed which form to whom, with a copy of the answers at that moment) has row security on, no policy and no
--     client grant: written by overseer_form_take_over() only, read by nobody signed in.
--   STAYS THE SAME: one responsible overseer per home (overseer__duty_homes / overseer__own_homes_of are untouched, so no reminder, late alert or
--     monthly task doubles); medication access; can_see_task(); due dates and who a task belongs to (a partner can move neither).
--   Needs no lock on public.task (functions only). Proof: supabase/tests/training_pair_shared_work/proof.sh.
set local lock_timeout = '3s';

-- ── 1. the switch ──
alter table public.overseer_cover add column if not exists shared_work boolean not null default false;
alter table public.overseer_cover add column if not exists reverse_user_coverage_id uuid;
alter table public.overseer_cover drop constraint if exists overseer_cover_shared_is_training;
alter table public.overseer_cover add constraint overseer_cover_shared_is_training check (not shared_work or training);

-- Is p_user the other half of a shared training pair with the signed-in overseer today? (either direction)
create or replace function public.overseer_pair_partner(p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and p_user is not null and p_user <> auth.uid() and exists (
    select 1 from public.overseer_cover c
    where c.shared_work and c.training and c.cancelled_at is null
      and public.overseer__today() between c.starts_on and c.ends_on
      and ((c.covering_user_id = auth.uid() and c.covered_user_id = p_user)
        or (c.covered_user_id = auth.uid() and c.covering_user_id = p_user))
      and public.overseer__role_of(c.covered_user_id) = 'home_overseer'
      and public.overseer__role_of(c.covering_user_id) = 'home_overseer')
$$;
revoke all on function public.overseer_pair_partner(uuid) from public, anon;
grant execute on function public.overseer_pair_partner(uuid) to authenticated, service_role;

-- ... and is this one of the pair's homes: the TRAINER'S OWN homes (the covered person's), never homes she covers for somebody else.
create or replace function public.overseer_pair_ok(p_user uuid, p_facility_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_facility_id is not null and public.overseer_pair_partner(p_user) and exists (
    select 1 from public.overseer_cover c
    where c.shared_work and c.training and c.cancelled_at is null
      and public.overseer__today() between c.starts_on and c.ends_on
      and ((c.covering_user_id = auth.uid() and c.covered_user_id = p_user)
        or (c.covered_user_id = auth.uid() and c.covering_user_id = p_user))
      and p_facility_id in (select public.overseer__own_homes_of(c.covered_user_id)))
$$;
revoke all on function public.overseer_pair_ok(uuid, uuid) from public, anon;
grant execute on function public.overseer_pair_ok(uuid, uuid) to authenticated, service_role;

-- ── 2. the record of every form that changed hands ──
create table if not exists public.overseer_form_handoff (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in ('walkthrough', 'mar_check', 'scorecard')),
  form_id      uuid not null,
  facility_id  uuid not null references public.facility(id),
  week_start   date not null,
  from_user_id uuid not null references public.user_profile(id),
  to_user_id   uuid not null references public.user_profile(id),
  answers      jsonb not null default '[]'::jsonb,
  at           timestamptz not null default now()
);
comment on table public.overseer_form_handoff is
  'A shared training pair: each time one overseer took over a draft the other had started, with the answers as they stood then. Written only by overseer_form_take_over(). No client access.';
create index if not exists idx_overseer_form_handoff_form on public.overseer_form_handoff (form_id, at desc);
alter table public.overseer_form_handoff enable row level security;
revoke all on public.overseer_form_handoff from public, anon, authenticated;
grant all on public.overseer_form_handoff to service_role;

-- ── 3. existing functions: the live bodies, each with only the pair allowance added ──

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
  if auth.uid() is distinct from old.assigned_to and not public.overseer_pair_ok(old.assigned_to, old.facility_id) then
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
  if auth.uid() is distinct from old.assigned_to and not public.overseer_pair_ok(old.assigned_to, old.facility_id) then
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
       and (old.assigned_to = v_uid or (old.assigned_by is distinct from v_uid and public.overseer_pair_partner(old.assigned_to)))
       and (select public.overseer_lock_applies()) then
      raise exception 'You cannot change the due date of your own task. Use "Ask for more time" on the task.'
        using errcode = '42501';
    end if;

    -- ... and she cannot hand her own task to someone else: that would let her edit the date while it is theirs (when she is also the
    -- task's assigner she can still see and update it) and then take it back. A reassignment goes through Operations.
    if new.assigned_to is distinct from old.assigned_to
       and v_signed
       and v_uid is not null
       and (old.assigned_to = v_uid or (old.assigned_by is distinct from v_uid and public.overseer_pair_partner(old.assigned_to)))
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
                   and (t.assigned_to = auth.uid() or public.overseer_pair_ok(t.assigned_to, t.facility_id) or (t.status = 'submitted' and public.maintenance_proof__is_team_lead())))
$$;
revoke all on function public.maintenance_proof__can_read(uuid) from public, anon, authenticated;
grant execute on function public.maintenance_proof__can_read(uuid) to service_role;

create or replace function public.maintenance_proof__can_upload(p_task_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.maintenance_proof__on() and auth.uid() is not null
     and exists (select 1 from public.task t where t.id = p_task_id and (t.assigned_to = auth.uid() or public.overseer_pair_ok(t.assigned_to, t.facility_id)) and t.status in ('pending', 'rework'))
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
  select * into t from public.task where id = p_task_id and (assigned_to = auth.uid() or public.overseer_pair_ok(assigned_to, facility_id)) for update;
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
  v_doer := t.assigned_to = auth.uid() or public.overseer_pair_ok(t.assigned_to, t.facility_id);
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
  select * into t from public.task where id = p_task_id and (assigned_to = auth.uid() or public.overseer_pair_ok(assigned_to, facility_id)) for update;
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
  if c.reverse_user_coverage_id is not null then
    update public.user_coverage set starts_on = least(starts_on, v_today - 1), ends_on = v_today - 1
     where id = c.reverse_user_coverage_id and covered_user_id = c.covering_user_id and covering_user_id = c.covered_user_id;
  end if;
  return jsonb_build_object('ok', true, 'dry_run', false, 'id', c.id);
end $$;
revoke all on function public.overseer_cover_end(uuid, boolean) from public, anon;
grant execute on function public.overseer_cover_end(uuid, boolean) to authenticated, service_role;

create or replace function public.walkthrough_training_view(p_owner uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not (public.walkthrough_training_can_view(p_owner) or public.overseer_pair_partner(p_owner)) then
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
    where w.overseer_id = p_owner and (public.walkthrough_training_can_view(p_owner) or public.overseer_pair_ok(p_owner, w.facility_id)) and not w.is_practice and w.status <> 'cancelled'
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
      and (public.walkthrough_training_can_view(w.overseer_id) or public.overseer_pair_ok(w.overseer_id, w.facility_id)));
end $$;
revoke all on function public.walkthrough_training_can_read_photo(text) from public, anon;
grant execute on function public.walkthrough_training_can_read_photo(text) to authenticated, service_role;

-- ── 4. taking over a form ──
-- The partner's unfinished forms at the pair's homes: walkthroughs and MAR checks of this week, scorecards of this week and last.
create or replace function public.overseer_pair_forms() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_week date := public.overseer__week_start(public.overseer__today());
begin
  if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  return jsonb_build_object('ok', true, 'forms', coalesce((
    select jsonb_agg(jsonb_build_object('kind', x.kind, 'form_id', x.id, 'scorecard_kind', x.sc_kind, 'facility_id', x.facility_id,
             'home_number', f.home_number, 'home_name', f.name, 'week_start', x.week_start,
             'started_by', nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''), 'answered', x.n, 'last_saved_at', x.last_at)
           order by f.home_number, x.kind, x.sc_kind)
    from (
      select 'walkthrough'::text kind, w.id, null::text sc_kind, w.facility_id, w.week_start, w.overseer_id,
             (select count(*) from public.walkthrough_answer a where a.walkthrough_id = w.id) n,
             (select max(a.updated_at) from public.walkthrough_answer a where a.walkthrough_id = w.id) last_at
        from public.walkthrough w
       where w.status = 'draft' and not w.is_practice and w.week_start = v_week and w.overseer_id <> auth.uid()
      union all
      select 'mar_check', c.id, null, c.facility_id, c.week_start, c.overseer_id,
             (select count(*) from public.mar_check_resident r where r.mar_check_id = c.id and r.status is not null), c.updated_at
        from public.mar_check c
       where c.status = 'draft' and not c.is_practice and c.week_start = v_week and c.overseer_id <> auth.uid()
      union all
      select 'scorecard', s.id, s.kind, s.facility_id, s.week_start, s.overseer_id,
             (select count(*) from public.scorecard_answer a where a.scorecard_id = s.id and (a.rating is not null or a.status is not null)), s.created_at
        from public.scorecard s
       where s.status = 'draft' and not s.is_practice and s.week_start in (v_week, v_week - 7) and s.overseer_id <> auth.uid()
    ) x
    join public.facility f on f.id = x.facility_id
    join public.user_profile up on up.id = x.overseer_id
    where public.overseer_pair_ok(x.overseer_id, x.facility_id)), '[]'::jsonb));
end $$;
revoke all on function public.overseer_pair_forms() from public, anon;
grant execute on function public.overseer_pair_forms() to authenticated, service_role;

-- Makes the caller the owner of one of those forms. From then on only the caller can save or submit it (every save / submit function asks for
-- the owner), so two people can never overwrite each other; the other half of the pair can take it back the same way.
create or replace function public.overseer_form_take_over(p_kind text, p_form_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid(); v_week date := public.overseer__week_start(public.overseer__today());
  v_from uuid; v_home uuid; v_fweek date; v_status text; v_practice boolean; v_mine uuid; v_snap jsonb;
begin
  if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_kind = 'walkthrough' then
    select overseer_id, facility_id, week_start, status, is_practice into v_from, v_home, v_fweek, v_status, v_practice
      from public.walkthrough where id = p_form_id for update;
  elsif p_kind = 'mar_check' then
    select overseer_id, facility_id, week_start, status, is_practice into v_from, v_home, v_fweek, v_status, v_practice
      from public.mar_check where id = p_form_id for update;
  elsif p_kind = 'scorecard' then
    select overseer_id, facility_id, week_start, status, is_practice into v_from, v_home, v_fweek, v_status, v_practice
      from public.scorecard where id = p_form_id for update;
  end if;
  if v_from is null or v_practice then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if v_from = v_uid then return jsonb_build_object('ok', true, 'already_yours', true); end if;
  if not public.overseer_pair_ok(v_from, v_home) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if v_status <> 'draft' then return jsonb_build_object('ok', false, 'code', 'not_draft', 'error', 'This one is already finished.'); end if;
  if not (v_fweek = v_week or (p_kind = 'scorecard' and v_fweek = v_week - 7)) then
    return jsonb_build_object('ok', false, 'code', 'old_week', 'error', 'This one is from an earlier week, so it can no longer be taken over.');
  end if;

  -- Her own form for the same home and week: an untouched one (opened by accident) is set aside, a started one is never thrown away.
  if p_kind = 'walkthrough' then
    select w.id into v_mine from public.walkthrough w
      where w.overseer_id = v_uid and w.facility_id = v_home and w.week_start = v_fweek and w.status <> 'cancelled' for update;
    if v_mine is not null then
      update public.walkthrough w set status = 'cancelled' where w.id = v_mine and w.status = 'draft' and w.arrival_at is null
         and not exists (select 1 from public.walkthrough_answer a where a.walkthrough_id = w.id);
      if not found then return jsonb_build_object('ok', false, 'code', 'have_own', 'error', 'You already have your own walkthrough for this home this week.'); end if;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('item_id', a.item_id, 'resident_label', a.resident_label, 'status', a.status, 'note', a.note,
             'urgent', a.urgent, 'photo_paths', a.photo_paths, 'updated_at', a.updated_at)), '[]'::jsonb)
      into v_snap from public.walkthrough_answer a where a.walkthrough_id = p_form_id;
    update public.walkthrough set overseer_id = v_uid, client_key = gen_random_uuid() where id = p_form_id;
  elsif p_kind = 'mar_check' then
    select c.id into v_mine from public.mar_check c
      where c.overseer_id = v_uid and c.facility_id = v_home and c.week_start = v_fweek and c.status <> 'cancelled' for update;
    if v_mine is not null then
      update public.mar_check c set status = 'cancelled', updated_at = now() where c.id = v_mine and c.status = 'draft'
         and not exists (select 1 from public.mar_check_resident r where r.mar_check_id = c.id and (r.status is not null or nullif(btrim(r.note), '') is not null))
         and not exists (select 1 from public.mar_check_issue i where i.mar_check_id = c.id)
         and not exists (select 1 from public.mar_check_notice n where n.mar_check_id = c.id);
      if not found then return jsonb_build_object('ok', false, 'code', 'have_own', 'error', 'You already have your own MAR check for this home this week.'); end if;
    end if;
    select jsonb_build_object(
             'residents', coalesce((select jsonb_agg(to_jsonb(r) - 'resident_name') from public.mar_check_resident r where r.mar_check_id = p_form_id), '[]'::jsonb),
             'issues', coalesce((select jsonb_agg(to_jsonb(i)) from public.mar_check_issue i where i.mar_check_id = p_form_id), '[]'::jsonb),
             'notices', coalesce((select jsonb_agg(to_jsonb(n)) from public.mar_check_notice n where n.mar_check_id = p_form_id), '[]'::jsonb)) into v_snap;
    update public.mar_check set overseer_id = v_uid, client_key = gen_random_uuid(), updated_at = now() where id = p_form_id;
  else
    select jsonb_build_object('notes', s.notes, 'answers', coalesce((select jsonb_agg(to_jsonb(a)) from public.scorecard_answer a where a.scorecard_id = s.id), '[]'::jsonb))
      into v_snap from public.scorecard s where s.id = p_form_id;
    update public.scorecard set overseer_id = v_uid, client_key = gen_random_uuid() where id = p_form_id;
  end if;

  insert into public.overseer_form_handoff (kind, form_id, facility_id, week_start, from_user_id, to_user_id, answers, at)
  values (p_kind, p_form_id, v_home, v_fweek, v_from, v_uid, v_snap, clock_timestamp());
  return jsonb_build_object('ok', true, 'kind', p_kind, 'form_id', p_form_id, 'facility_id', v_home);
end $$;
revoke all on function public.overseer_form_take_over(text, uuid) from public, anon;
grant execute on function public.overseer_form_take_over(text, uuid) to authenticated, service_role;

-- When did this form last change hands? Owner only. A phone that still holds older answers than this must not send them back over newer ones.
create or replace function public.overseer_form_last_handoff(p_form_id uuid) returns timestamptz
language sql stable security definer set search_path = public, pg_temp as $$
  select max(h.at) from public.overseer_form_handoff h
   where h.form_id = p_form_id
     and (exists (select 1 from public.walkthrough w where w.id = p_form_id and w.overseer_id = auth.uid())
       or exists (select 1 from public.mar_check c where c.id = p_form_id and c.overseer_id = auth.uid())
       or exists (select 1 from public.scorecard s where s.id = p_form_id and s.overseer_id = auth.uid()))
$$;
revoke all on function public.overseer_form_last_handoff(uuid) from public, anon;
grant execute on function public.overseer_form_last_handoff(uuid) to authenticated, service_role;

-- The person a form was taken from must not get a second, blank one for the same home and week by opening the page again.
create or replace function public.overseer_form_no_duplicate() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_name text;
begin
  if new.is_practice or new.facility_id is null then return new; end if;
  if tg_table_name = 'walkthrough' then
    select coalesce(up.first_name, 'the other overseer') into v_name
      from public.overseer_form_handoff h join public.walkthrough w on w.id = h.form_id and w.status <> 'cancelled' and w.overseer_id <> new.overseer_id
      join public.user_profile up on up.id = w.overseer_id
     where h.kind = 'walkthrough' and h.from_user_id = new.overseer_id and h.facility_id = new.facility_id and h.week_start = new.week_start limit 1;
  else
    select coalesce(up.first_name, 'the other overseer') into v_name
      from public.overseer_form_handoff h join public.mar_check c on c.id = h.form_id and c.status <> 'cancelled' and c.overseer_id <> new.overseer_id
      join public.user_profile up on up.id = c.overseer_id
     where h.kind = 'mar_check' and h.from_user_id = new.overseer_id and h.facility_id = new.facility_id and h.week_start = new.week_start limit 1;
  end if;
  if v_name is not null then
    raise exception '% took this one over. If it is not finished, you can take it back under Training on your Today page.', v_name using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.overseer_form_no_duplicate() from public, anon;
drop trigger if exists trg_walkthrough_no_duplicate_after_handoff on public.walkthrough;
create trigger trg_walkthrough_no_duplicate_after_handoff before insert on public.walkthrough
  for each row execute function public.overseer_form_no_duplicate();
drop trigger if exists trg_mar_check_no_duplicate_after_handoff on public.mar_check;
create trigger trg_mar_check_no_duplicate_after_handoff before insert on public.mar_check
  for each row execute function public.overseer_form_no_duplicate();

-- ── 5. turning it on and off ──
-- On: also gives the trainer the trainee's tasks (the same user_coverage row cover already uses, the other way round). Off: takes it back.
create or replace function public.overseer_cover_set_shared(p_cover_id uuid, p_on boolean, p_dry_run boolean default true) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_today date := public.overseer__today(); c public.overseer_cover; v_ucid uuid;
begin
  if auth.uid() is null or not public.is_exec() then
    raise exception 'Only an executive can change a training pair.' using errcode = '42501';
  end if;
  select * into c from public.overseer_cover where id = p_cover_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'No such training pair.'); end if;
  if c.cancelled_at is not null or c.ends_on < v_today then return jsonb_build_object('ok', false, 'error', 'This training pair has already ended.'); end if;
  if not c.training then return jsonb_build_object('ok', false, 'error', 'Only a training pair can share work.'); end if;
  if p_on is null then return jsonb_build_object('ok', false, 'error', 'Say on or off.'); end if;
  if c.shared_work = p_on then return jsonb_build_object('ok', true, 'unchanged', true, 'shared_work', p_on); end if;
  if p_on and (public.overseer__role_of(c.covered_user_id) is distinct from 'home_overseer' or public.overseer__role_of(c.covering_user_id) is distinct from 'home_overseer') then
    return jsonb_build_object('ok', false, 'error', 'Both people need an active overseer login.');
  end if;
  if p_dry_run then return jsonb_build_object('ok', true, 'dry_run', true, 'shared_work', p_on); end if;
  if p_on then
    insert into public.user_coverage (covered_user_id, covering_user_id, starts_on, ends_on, note, created_by)
    values (c.covering_user_id, c.covered_user_id, greatest(c.starts_on, v_today), c.ends_on, 'Training pair, shared work', public.effective_actor_uuid(auth.uid()))
    returning id into v_ucid;
    update public.overseer_cover set shared_work = true, reverse_user_coverage_id = v_ucid where id = c.id;
  else
    update public.user_coverage set starts_on = least(starts_on, v_today - 1), ends_on = v_today - 1
     where id = c.reverse_user_coverage_id and covered_user_id = c.covering_user_id and covering_user_id = c.covered_user_id;
    update public.overseer_cover set shared_work = false, reverse_user_coverage_id = null where id = c.id;
  end if;
  return jsonb_build_object('ok', true, 'dry_run', false, 'shared_work', p_on);
end $$;
revoke all on function public.overseer_cover_set_shared(uuid, boolean, boolean) from public, anon;
grant execute on function public.overseer_cover_set_shared(uuid, boolean, boolean) to authenticated, service_role;

-- ── 6. turn it on for the one pair the owner asked for (exact window id; does nothing if it is gone, ended or already on) ──
do $pair$
declare c public.overseer_cover; v_ucid uuid;
begin
  select * into c from public.overseer_cover
   where id = '1e7073f0-4f62-4202-bdb6-82c546375beb' and training and cancelled_at is null and not shared_work
     and ends_on >= public.overseer__today() for update;
  if not found then raise notice 'training pair window not found; nothing turned on'; return; end if;
  insert into public.user_coverage (covered_user_id, covering_user_id, starts_on, ends_on, note, created_by)
  values (c.covering_user_id, c.covered_user_id, greatest(c.starts_on, public.overseer__today()), c.ends_on, 'Training pair, shared work', c.created_by)
  returning id into v_ucid;
  update public.overseer_cover set shared_work = true, reverse_user_coverage_id = v_ucid where id = c.id;
end $pair$;
