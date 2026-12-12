-- Walkthrough task rules (follows #1450, the repair proof photos): cancel only by leadership, in-app escalation, a review link that
-- opens, and review scope. DRAFT. Pending owner approval. Not live until merged.
--
-- Owner decisions (Troy, 2026-12-12):
--   1. A task the walkthrough created (task_type 'walkthrough_item') can be CANCELLED only by leadership: the PRIMARY functional role is
--      executive_director, app_manager, home_director or compliance_manager (Team Lead) = public.overseer__is_leadership(), the check the rest
--      of the portal already uses. The assignee (overseer or Maintenance member) and the creator can no longer cancel it. A refusal is 42501.
--      Leadership cancels through public.walkthrough_task_cancel(task, reason). This rule is NOT behind the maintenance_proof switch: it is on
--      as soon as this file is applied.
--   2. Escalation, IN-APP ONLY (system_alert rows with no task_id, promotable = false; no task, no email, no outbox row):
--        * a walkthrough task not completed (pending / rework) by its Thursday due date, and
--        * a repair that was submitted for review and is still waiting,
--      climb the SAME ladder as the late_alert rule: the Team Lead one work day after, the Home Director two work days after (role, label,
--      scope and the day counts are READ from overseer_rule 'late_alert' and 'rhythm.walkthrough'; none is typed here).
--      The overdue alerts are one per home per due date (a count, never a name or a note), so one missed Thursday is a handful of alerts and
--      not one per task. The review alerts are one per submitted repair per submission.
--      The sweep ships OFF twice: overseer_rule 'walkthrough_escalation_enabled' = false, and the cron job registered INACTIVE. The duty
--      engine (duty_alerts_enabled) is not touched.
--   3. The "repair proof waiting" alert to the Team Leads opened /tasks?task=<id>, which a Team Lead cannot open (task rows are visible only to
--      their parties). It now opens the repair review: /care-home?facility_id=<home>&tab=today&repair=<task>.
--   4. Review scope: Team Leads, Home Directors, executives and the Maintenance Primary and backups see all homes; an Administrator Overseer
--      only her own homes. public.maintenance_review_scope_ok(home) is that rule, applied to the two review lists. It is a constant true for
--      everyone who can call those lists today and widens nothing: an overseer who is not also leadership or in the Maintenance group is still
--      refused by both lists (42501), exactly as before.
--
-- NOT changed: self-approval (a Team Lead, or the Primary on his own repair, may still approve it); the photo rules; maintenance_proof_enabled
-- (stays OFF; this file never writes it); task-reminder-sweep (not touched); the duty engine; who may reassign; delete (still refused for
-- everyone signed in, by the guard); reopen; the make-up task type.
--
-- No billing, payment, payout or resident object is touched. No table or policy is created or changed. No privilege is widened.
-- Rollback: supabase/rollbacks/20261212167000_rollback_walkthrough_task_rules.sql

-- ── 1. the switch (OFF) ─────────────────────────────────────────────────────────────────────────────
insert into public.overseer_rule (key, value, note) values
  ('walkthrough_escalation_enabled', 'false'::jsonb,
   'Switch for the walkthrough task and repair-review escalation alerts (in-app only). ON only when the value is exactly true (or the text "true").')
on conflict (key) do nothing;

create or replace function public.walkthrough_escalation__on() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select r.value in ('true'::jsonb, '"true"'::jsonb) from public.overseer_rule r where r.key = 'walkthrough_escalation_enabled'), false)
$$;

-- ── 2. the review link (one definition, used by the submit alert and the sweep) ─────────────────────
create or replace function public.repair_review_url(p_facility uuid, p_task uuid) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when p_facility is null then '/care-home?tab=today&repair=' || p_task::text
              else '/care-home?facility_id=' || p_facility::text || '&tab=today&repair=' || p_task::text end
$$;

-- ── 3. review scope ─────────────────────────────────────────────────────────────────────────────────
-- Leadership (Team Lead, Home Director, executive, app manager) and the Maintenance group (Primary and backups): every home. An
-- Administrator Overseer who is neither: only the homes she is assigned to (overseer__my_homes). Anyone else, and a signed-out caller: no.
create or replace function public.maintenance_review_scope_ok(p_facility uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
         public.overseer__is_leadership()
      or public.overseer__is_member()
      or (public.overseer__is_overseer() and public.overseer__home_ok(p_facility)))
$$;

-- ── 4. cancel: leadership only ──────────────────────────────────────────────────────────────────────
-- The task guard: the live text (#1450) + one refusal, placed after the delete / insert refusal and before the field check.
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

create or replace function public.walkthrough_task_cancel(p_task_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.task; v_reason text := nullif(btrim(p_reason), '');
begin
  if auth.uid() is null or not public.overseer__is_leadership() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if v_reason is null or char_length(v_reason) < 3 then
    return jsonb_build_object('ok', false, 'error', 'Tell us why you are cancelling it (at least 3 characters).');
  end if;
  select * into t from public.task where id = p_task_id and task_type = 'walkthrough_item' for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That walkthrough task was not found.'); end if;
  if t.status not in ('pending', 'rework', 'submitted') then return jsonb_build_object('ok', false, 'error', 'That task is already closed.'); end if;
  update public.task set status = 'cancelled', closed_at = now(), last_activity_at = now(), snoozed_until = null,
         review_note = v_reason, updated_at = now() where id = p_task_id;
  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (p_task_id, 'cancelled', t.status, 'cancelled', public.effective_actor_uuid(auth.uid()), 'Cancelled by leadership: ' || v_reason);
  -- the same tidy-up the Tasks page does for any cancel: alerts about this task close with it
  update public.system_alert set resolved_at = now(), resolved_by = 'walkthrough_task_cancel', resolved_notes = 'The task was cancelled.', updated_at = now()
   where source_entity_type = 'task' and source_entity_id = p_task_id::text and resolved_at is null;
  return jsonb_build_object('ok', true);
end $$;

-- ── 5. the alert link ───────────────────────────────────────────────────────────────────────────────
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
     'Repair proof waiting for approval at home #' || coalesce(v_home, '?'), 'Tap to open the repair review and look at the photos.',
     public.repair_review_url(t.facility_id, p_task_id), 'task', p_task_id::text, 'maintenance_proof_submit', 'none', false)
  on conflict do nothing;
  return jsonb_build_object('ok', true);
end $$;

-- ── 6. review scope on the two review lists (live text + one condition each) ───────────────────────────
create or replace function public.maintenance_repair_list(p_status text default 'open') returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_leadership() or public.overseer__is_member()) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_status not in ('open', 'closed', 'all') then return jsonb_build_object('ok', false, 'error', 'Use open, closed or all.'); end if;
  return jsonb_build_object('ok', true, 'repairs', coalesce((
    select jsonb_agg(jsonb_build_object('task_id', t.id, 'facility_id', t.facility_id, 'home_number', f.home_number,
      'home_name', regexp_replace(f.name, '^#\d+\s*', ''), 'item_label', i.label, 'note', a.note, 'due_date', t.due_date,
      'urgent', a.urgent, 'status', t.status, 'assigned_to', t.assigned_to,
      'assigned_name', btrim(coalesce(au.first_name, '') || ' ' || coalesce(au.last_name, '')),
      'on_it_at', s.on_it_at, 'on_it_by_name', btrim(coalesce(ou.first_name, '') || ' ' || coalesce(ou.last_name, '')),
      'photo_count', cardinality(a.photo_paths) + case when s.closed_photo_path is null then 0 else 1 end, 'created_at', t.created_at,
      'mine', t.assigned_to = auth.uid(),
      'question_state', case when qs.asked_at is null then 'none' when qs.answered_at is null then 'waiting' else 'answered' end,
      'question_asked_at', qs.asked_at, 'question_answered_at', qs.answered_at)
      order by a.urgent desc, t.due_date, t.created_at)
    from public.overseer_repair_state s
    join public.task t on t.id = s.task_id
    join public.walkthrough_answer a on a.id = s.answer_id
    join public.walkthrough_item i on i.id = a.item_id
    join public.facility f on f.id = t.facility_id
    left join public.user_profile au on au.id = t.assigned_to
    left join public.user_profile ou on ou.id = s.on_it_by
    left join lateral (
      select q.created_at as asked_at,
             (select min(c.created_at) from public.task_comment c
               where c.task_id = t.id and c.author_id = t.assigned_by and c.created_at > q.created_at) as answered_at
        from public.task_comment q where q.task_id = t.id and q.kind = 'question'
       order by q.created_at desc limit 1) qs on true
    where public.maintenance_review_scope_ok(t.facility_id)
      and (p_status = 'all' or (p_status = 'open' and t.status in ('pending', 'rework', 'submitted'))
           or (p_status = 'closed' and t.status in ('approved', 'cancelled')))), '[]'::jsonb));
end $$;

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
    where t.task_type = 'walkthrough_item' and t.status = 'submitted' and public.maintenance_proof__can_review(t.id)
      and public.maintenance_review_scope_ok(t.facility_id)), '[]'::jsonb));
end $$;

-- ── 7. the escalation sweep (in-app only) ───────────────────────────────────────────────────────────
-- Dry run by default. With the switch OFF a real run writes nothing; a dry run says what a run would do once it is on.
create or replace function public.walkthrough_task_escalation_sweep(p_dry_run boolean default true, p_today date default null)
returns table (o_action text, o_kind text, o_level text, o_home text, o_ref text, o_due date, o_level_date date, o_recipient text, o_detail text, o_key text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c_excluded_homes constant text[] := array['5'];
  v_today date := coalesce(p_today, public.overseer__today());
  v_on boolean := public.walkthrough_escalation__on();
  v_la jsonb; v_role1 text; v_role2 text; v_label1 text; v_label2 text; v_ok1 boolean := true; v_ok2 boolean := true;
  v_late integer[]; v_gate date;
  v_l1 date; v_l2 date; v_lv integer; v_ld date; v_role text; v_label text; v_key text; v_title text; v_desc text; v_url text; v_rows integer;
  v_type text; v_recipient text; v_still boolean; v_n integer; v_parts text[];
  g record; r record; a record;
begin
  if not p_dry_run and not v_on then
    return query select 'disabled: walkthrough_escalation_enabled is off, nothing written'::text, null::text, null::text, null::text, null::text,
                        null::date, null::date, null::text, null::text, null::text;
    return;
  end if;
  if p_dry_run and not v_on then
    return query select 'note: walkthrough_escalation_enabled is OFF; this shows what a run would create once it is on'::text, null::text, null::text,
                        null::text, null::text, null::date, null::date, null::text, null::text, null::text;
  end if;
  if not public.is_work_day(v_today) then
    return query select 'not a work day: nothing to do'::text, null::text, null::text, null::text, null::text, null::date, null::date, null::text, null::text, null::text;
    return;
  end if;

  -- the same ladder as the late-alert rule: who, what they are called, and how many work days after
  v_la := public.overseer__duty_rule('late_alert');
  v_role1  := nullif(btrim(v_la ->> 'day1_role'), '');  v_role2  := nullif(btrim(v_la ->> 'day2_role'), '');
  v_label1 := coalesce(nullif(btrim(v_la ->> 'day1_label'), ''), v_role1);
  v_label2 := coalesce(nullif(btrim(v_la ->> 'day2_label'), ''), v_role2);
  if v_role1 is null or coalesce(v_la ->> 'day1_scope', '') <> 'all' then
    v_ok1 := false;
    return query select 'warning: late_alert day 1 role or scope is not usable, no day 1 alerts'::text, null::text, null::text, null::text, null::text, null::date, null::date, null::text, null::text, null::text;
  elsif not exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                     where coalesce(up.is_active, false) and public.normalize_role(fa.assigned_role) = v_role1) then
    v_ok1 := false;
    return query select ('warning: nobody active holds the day 1 role (' || v_role1 || '), no day 1 alerts')::text, null::text, null::text, null::text, null::text, null::date, null::date, null::text, null::text, null::text;
  end if;
  if v_role2 is null or coalesce(v_la ->> 'day2_scope', '') <> 'all' then
    v_ok2 := false;
    return query select 'warning: late_alert day 2 role or scope is not usable, no day 2 alerts'::text, null::text, null::text, null::text, null::text, null::date, null::date, null::text, null::text, null::text;
  elsif not exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                     where coalesce(up.is_active, false) and public.normalize_role(fa.assigned_role) = v_role2) then
    v_ok2 := false;
    return query select ('warning: nobody active holds the day 2 role (' || v_role2 || '), no day 2 alerts')::text, null::text, null::text, null::text, null::text, null::date, null::date, null::text, null::text, null::text;
  end if;
  v_late := public.overseer__duty_late_days('walkthrough');
  v_gate := public.overseer__duty_gate(public.overseer__duty_gate_key('walkthrough', 'late'));
  if v_late is null or v_gate is null then
    return query select 'warning: rhythm.walkthrough late days or walkthrough_late_start_week is missing or invalid, nothing done'::text, null::text, null::text, null::text, null::text, null::date, null::date, null::text, null::text, null::text;
    return;
  end if;

  if not p_dry_run then perform pg_advisory_xact_lock(hashtext('walkthrough_task_escalation_sweep')); end if;

  -- (1) walkthrough tasks past their Thursday: one alert per home per due date, with a count
  for g in
    select t.facility_id, t.due_date as due, f.home_number, regexp_replace(f.name, '^#\d+\s*', '') as home_name, count(*)::integer as n
      from public.task t join public.facility f on f.id = t.facility_id
     where t.task_type = 'walkthrough_item' and t.status in ('pending', 'rework') and t.due_date < v_today
       and f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
       and f.home_number <> all (c_excluded_homes) and f.name !~* 'practice'
       and public.overseer__week_start(t.due_date) >= v_gate
     group by t.facility_id, t.due_date, f.home_number, f.name
     order by f.home_number::integer, t.due_date
  loop
    v_l1 := public.add_work_days(g.due, v_late[1]);
    v_l2 := public.add_work_days(g.due, v_late[2]);
    for v_lv in 1 .. 2 loop
      if v_lv = 1 then
        if not v_ok1 or v_today < v_l1 then continue; end if;
        v_ld := v_l1; v_role := v_role1; v_label := v_label1;
      else
        if not v_ok2 or v_today < v_l2 then continue; end if;
        v_ld := v_l2; v_role := v_role2; v_label := v_label2;
      end if;
      v_recipient := v_label || ' (' || v_role || ')';
      v_key := 'walkthrough_escalation:overdue:day' || v_lv || ':' || g.due::text || ':' || g.facility_id::text;
      if exists (select 1 from public.system_alert sa where sa.context_key = v_key) then
        return query select 'skipped: already created'::text, 'overdue'::text, 'day' || v_lv, g.home_number, null::text, g.due, v_ld, v_recipient, g.n || ' task(s)', v_key;
        continue;
      end if;
      if p_dry_run then
        return query select 'would create'::text, 'overdue'::text, 'day' || v_lv, g.home_number, null::text, g.due, v_ld, v_recipient, g.n || ' task(s)', v_key;
        continue;
      end if;
      v_title := 'Walkthrough tasks not done, day ' || v_lv || ' late - Home #' || g.home_number;
      v_desc  := g.n || ' walkthrough task' || case when g.n = 1 then '' else 's' end || ' for home #' || g.home_number || ' (' || g.home_name
              || ') ' || case when g.n = 1 then 'was' else 'were' end || ' due ' || to_char(g.due, 'FMDay, FMMon FMDD')
              || ' and ' || case when g.n = 1 then 'is' else 'are' end || ' not done. This is the day ' || v_lv || ' late alert, sent to the ' || v_label || '.';
      v_url := '/care-home?facility_id=' || g.facility_id::text || '&tab=today';
      insert into public.system_alert
        (alert_type, alert_domain, severity, assigned_role, notify_roles, facility_id, triggered_at, triggered_by_action, escalation_status,
         context_key, title, description, action_url, source_entity_type, source_entity_id, promotable)
      values ('walkthrough_task_late_day' || v_lv, 'walkthrough', 'warning', v_role, array[v_role], g.facility_id, now(), 'walkthrough_task_escalation_sweep', 'none',
              v_key, v_title, v_desc, v_url, 'walkthrough_task_overdue', 'overdue|' || g.due::text || '|' || g.facility_id::text, false)
      on conflict (context_key) where resolved_at is null do nothing;
      get diagnostics v_rows = row_count;
      return query select (case when v_rows = 1 then 'created' else 'skipped: already created' end)::text, 'overdue'::text, 'day' || v_lv, g.home_number, null::text,
                          g.due, v_ld, v_recipient, g.n || ' task(s)', v_key;
    end loop;
  end loop;

  -- (2) repairs submitted for review and still waiting: one alert per submitted repair per submission
  for r in
    select t.id, t.facility_id, f.home_number, i.label as item_label,
           (t.submitted_at at time zone 'America/Los_Angeles')::date as sub_date,
           (select count(*) from public.maintenance_proof_review pr where pr.task_id = t.id)::integer as n_reviews
      from public.task t
      join public.walkthrough_answer wa on wa.task_id = t.id
      join public.walkthrough_item i on i.id = wa.item_id and i.category = 'maintenance'
      join public.facility f on f.id = t.facility_id
     where t.task_type = 'walkthrough_item' and t.status = 'submitted' and t.submitted_at is not null
       and f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
       and f.home_number <> all (c_excluded_homes) and f.name !~* 'practice'
     order by f.home_number::integer, t.submitted_at, t.id
  loop
    v_l1 := public.add_work_days(r.sub_date, v_late[1]);
    v_l2 := public.add_work_days(r.sub_date, v_late[2]);
    for v_lv in 1 .. 2 loop
      if v_lv = 1 then
        if not v_ok1 or v_today < v_l1 then continue; end if;
        v_ld := v_l1; v_role := v_role1; v_label := v_label1;
      else
        if not v_ok2 or v_today < v_l2 then continue; end if;
        v_ld := v_l2; v_role := v_role2; v_label := v_label2;
      end if;
      v_recipient := v_label || ' (' || v_role || ')';
      v_key := 'walkthrough_escalation:review:day' || v_lv || ':' || r.id::text || ':' || r.n_reviews;
      if exists (select 1 from public.system_alert sa where sa.context_key = v_key) then
        return query select 'skipped: already created'::text, 'review'::text, 'day' || v_lv, r.home_number, r.id::text, r.sub_date, v_ld, v_recipient, r.item_label, v_key;
        continue;
      end if;
      if p_dry_run then
        return query select 'would create'::text, 'review'::text, 'day' || v_lv, r.home_number, r.id::text, r.sub_date, v_ld, v_recipient, r.item_label, v_key;
        continue;
      end if;
      v_title := 'Repair proof still waiting for approval, day ' || v_lv || ' - Home #' || r.home_number;
      v_desc  := 'A repair (' || r.item_label || ') at home #' || r.home_number || ' was submitted for review on ' || to_char(r.sub_date, 'FMDay, FMMon FMDD')
              || ' and has not been approved or sent back. This is the day ' || v_lv || ' alert, sent to the ' || v_label || '. Tap to open the repair review.';
      insert into public.system_alert
        (alert_type, alert_domain, severity, assigned_role, notify_roles, facility_id, triggered_at, triggered_by_action, escalation_status,
         context_key, title, description, action_url, source_entity_type, source_entity_id, promotable)
      values ('repair_review_late_day' || v_lv, 'walkthrough', 'warning', v_role, array[v_role], r.facility_id, now(), 'walkthrough_task_escalation_sweep', 'none',
              v_key, v_title, v_desc, public.repair_review_url(r.facility_id, r.id), 'task', r.id::text, false)
      on conflict (context_key) where resolved_at is null do nothing;
      get diagnostics v_rows = row_count;
      return query select (case when v_rows = 1 then 'created' else 'skipped: already created' end)::text, 'review'::text, 'day' || v_lv, r.home_number, r.id::text,
                          r.sub_date, v_ld, v_recipient, r.item_label, v_key;
    end loop;
  end loop;

  -- (3) close this sweep's own open alerts once the thing they are about is no longer true (its own two kinds only)
  for a in
    select sa.id, sa.context_key, sa.alert_type, sa.source_entity_id
      from public.system_alert sa
     where sa.resolved_at is null and sa.triggered_by_action = 'walkthrough_task_escalation_sweep'
       and sa.alert_type in ('walkthrough_task_late_day1', 'walkthrough_task_late_day2', 'repair_review_late_day1', 'repair_review_late_day2')
     order by sa.id
  loop
    v_still := true;
    if a.alert_type like 'walkthrough_task_late_day%' then
      v_parts := string_to_array(a.source_entity_id, '|');
      if array_length(v_parts, 1) = 3 and v_parts[2] ~ '^\d{4}-\d{2}-\d{2}$'
         and v_parts[3] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_still := exists (select 1 from public.task t where t.task_type = 'walkthrough_item' and t.status in ('pending', 'rework')
                            and t.facility_id = v_parts[3]::uuid and t.due_date = v_parts[2]::date);
      end if;
    else
      if a.source_entity_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_n := nullif(split_part(a.context_key, ':', 5), '')::integer;
        v_still := exists (select 1 from public.task t where t.id = a.source_entity_id::uuid and t.status = 'submitted')
               and (select count(*) from public.maintenance_proof_review pr where pr.task_id = a.source_entity_id::uuid) = coalesce(v_n, 0);
      end if;
    end if;
    if not v_still then
      if p_dry_run then
        return query select 'would resolve: no longer true'::text, null::text, null::text, null::text, a.source_entity_id, null::date, null::date, null::text, a.alert_type, a.context_key;
      else
        update public.system_alert sa set resolved_at = now(), resolved_by = 'walkthrough_task_escalation_sweep', resolved_notes = 'It is no longer true.', updated_at = now()
         where sa.id = a.id and sa.resolved_at is null;
        return query select 'resolved: no longer true'::text, null::text, null::text, null::text, a.source_entity_id, null::date, null::date, null::text, a.alert_type, a.context_key;
      end if;
    end if;
  end loop;
end;
$$;

-- ── 8. privileges (nothing widened) ─────────────────────────────────────────────────────────────────
-- ── 4b. the same rule must hold for the alert-closing job ───────────────────────────────────────────
-- resolve_alert_tasks() (run by the promote-alerts-to-tasks cron job, as postgres, so the guard above lets it through) cancels any open task whose
-- alert has a resolved_at. Any signed-in login can write a system_alert row (authenticated_all), so an assignee could have got her own walkthrough
-- task cancelled by writing a resolved alert that points at it. Found by the independent review. It already skips recurring_task; it now skips
-- walkthrough_item too. Live text read 2026-12-12 (md5 of prosrc c104359760f20612d7677e098d49113a) plus exactly that one condition.
create or replace function public.resolve_alert_tasks()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_closed integer := 0;
begin
  update public.task t
     set status           = 'cancelled',
         closed_at        = now(),
         review_note      = coalesce(
                              nullif(trim(a.resolved_notes), ''),
                              'Closed automatically: the system alert that raised this task was resolved.'),
         last_activity_at = now(),
         updated_at       = now()
    from public.system_alert a
   where a.task_id = t.id
     and a.resolved_at is not null
     and t.status not in ('approved', 'cancelled')
     and t.task_type is distinct from 'recurring_task'
     -- walkthrough tasks are cancelled by leadership only (walkthrough_task_cancel); a resolved alert row, which any signed-in login can write, must not do it
     and t.task_type is distinct from 'walkthrough_item';

  get diagnostics v_closed = row_count;
  return v_closed;
end;
$function$;

revoke all on function public.resolve_alert_tasks() from public, anon, authenticated;

revoke all on function public.walkthrough_escalation__on() from public, anon, authenticated, service_role;
revoke all on function public.repair_review_url(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.maintenance_review_scope_ok(uuid) from public, anon, authenticated, service_role;
revoke all on function public.walkthrough_task_escalation_sweep(boolean, date) from public, anon, authenticated, service_role;

revoke all on function public.walkthrough_task_cancel(uuid, text) from public, anon;
grant execute on function public.walkthrough_task_cancel(uuid, text) to authenticated, service_role;

-- Replaced functions keep their existing grants (CREATE OR REPLACE); restated here for the definer-grant guard. No privilege changes.
revoke all on function public.maintenance_proof_submit(uuid, text) from public, anon;
grant execute on function public.maintenance_proof_submit(uuid, text) to authenticated, service_role;
revoke all on function public.maintenance_repair_list(text) from public, anon;
grant execute on function public.maintenance_repair_list(text) to authenticated, service_role;
revoke all on function public.maintenance_proof_review_queue() from public, anon;
grant execute on function public.maintenance_proof_review_queue() to authenticated, service_role;

-- ── 9. the daily job, registered INACTIVE ───────────────────────────────────────────────────────────
-- Same shape as overseer-duty-engine-daily: ticks every hour (UTC), the WHERE lets only the Pacific hour in 'late_alert_hour' run it, and
-- the sweep returns at once on a weekend or holiday. Created only when absent, so a re-run never switches an owner-activated job off.
-- Turn on (switch first, on the owner's explicit go):
--   update public.overseer_rule set value = 'true'::jsonb, updated_at = now() where key = 'walkthrough_escalation_enabled';
--   select cron.alter_job((select jobid from cron.job where jobname = 'walkthrough-task-escalation-daily'), active := true);
do $$
declare
  v_jobid bigint;
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here - walkthrough-task-escalation-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'walkthrough-task-escalation-daily') then
    return;
  end if;
  v_jobid := cron.schedule('walkthrough-task-escalation-daily', '0 * * * *',
    'select public.walkthrough_task_escalation_sweep(false) where extract(hour from (now() at time zone ''America/Los_Angeles''))::integer = '
    || '(select (r.value #>> ''{}'')::integer from public.overseer_rule r where r.key = ''late_alert_hour'');');
  perform cron.alter_job(v_jobid, active := false);
end $$;

notify pgrst, 'reload schema';
